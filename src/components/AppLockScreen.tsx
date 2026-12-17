import { Button, Field } from './Controls.js'
import { useEffect, useRef, useState, type FormEvent, type JSX } from 'react'

import { bridge } from '../lib/bridge.js'
import { countUnit, t, useLocale } from '../lib/i18n.js'

interface AppLockScreenProps {
  onUnlock(passcode: string): Promise<boolean>
}

const MAX_ATTEMPTS = 5
const COOLDOWN_SECONDS = 10
const LOCK_STATE_KEY = 'reading-notes-lock-state'

interface LockState {
  failures: number
  /** 冷却截止时间戳；用时间戳而不是剩余秒数，重载渲染进程后冷却不会归零。 */
  cooldownUntil: number
}

interface LockError {
  text: string
  /** 冷却提示要在冷却结束时自动消失；密码错误、IPC 失败则保留到下一次提交。 */
  kind: 'cooldown' | 'attempt' | 'io'
}

/**
 * 锁屏文案一律写成「整句 + 占位符」（#222 / #223）。
 *
 * 原来是「尝试次数过多，请」+ 数字 +「秒后再试。」这样的半句拼接：中文能拼出来，
 * 但英文语序还原不了（"Too many attempts. Please wait" + "seconds and try again." 只会
 * 得到 "Please wait 10 seconds and try again." 这种偶然成立、换个数字/语言就崩的结果），
 * 词典里也只能按碎片收录。句子交给词典，数字只做占位符替换。
 */
function cooldownMessage(seconds: number): string {
  return t('尝试次数过多，请 {seconds} 秒后再试。').replace('{seconds}', String(seconds))
}

/** 冷却期间的倒计时文案（输入框占位符 / 按钮文案共用，不再各拼一次 `请等待` + `秒`）。 */
function waitMessage(seconds: number): string {
  return t('请等待 {seconds} 秒').replace('{seconds}', String(seconds))
}

/**
 * 密码错误的提示；剩余次数不足 2 次时追加提示。
 *
 * 英文里 "1 attempt" 和 "2 attempts" 不同形，所以按 `countUnit()` 选两条整句模板，
 * 而不是把「还可以尝试」和「次尝试。」拆开再拼。
 */
function attemptMessage(remaining: number): string {
  if (remaining > 2) return t('密码不对，请再试一次。')
  const template = countUnit(
    remaining,
    t('密码不对，请再试一次。还可以尝试 {count} 次。'),
    t('密码不对，请再试一次。还剩最后 {count} 次。'),
  )
  return template.replace('{count}', String(remaining))
}

/** 读取应用锁状态。 */
function readLockState(): LockState {
  try {
    const raw = localStorage.getItem(LOCK_STATE_KEY)
    if (!raw) return { failures: 0, cooldownUntil: 0 }
    const parsed = JSON.parse(raw) as Partial<LockState>
    const failures = typeof parsed.failures === 'number' && parsed.failures >= 0 ? parsed.failures : 0
    const cooldownUntil = typeof parsed.cooldownUntil === 'number' ? parsed.cooldownUntil : 0
    return { failures, cooldownUntil }
  } catch {
    return { failures: 0, cooldownUntil: 0 }
  }
}

/** 保存应用锁状态。 */
function writeLockState(state: LockState): void {
  try {
    localStorage.setItem(LOCK_STATE_KEY, JSON.stringify(state))
  } catch {
    // localStorage 不可用时退化为内存态。
  }
}

/** 渲染应用锁屏幕组件。 */
export function AppLockScreen({ onUnlock }: AppLockScreenProps): JSX.Element {
  useLocale()
  const inputRef = useRef<HTMLInputElement>(null)
  const [initial] = useState(readLockState)
  const [passcode, setPasscode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<LockError | null>(null)
  const [failures, setFailures] = useState(initial.failures)
  const [cooldownUntil, setCooldownUntil] = useState(initial.cooldownUntil)
  const [now, setNow] = useState(() => Date.now())
  const cooldown = Math.max(0, Math.ceil((cooldownUntil - now) / 1000))

  useEffect(() => {
    if (cooldownUntil <= Date.now()) return
    setNow(Date.now())
    const timer = window.setInterval(() => {
      const current = Date.now()
      setNow(current)
      if (current < cooldownUntil) return
      window.clearInterval(timer)
      // 冷却结束就撤掉「次数过多」的提示：此时输入框已经可以重新输入，留着过期报错会让人以为仍被锁。
      setError((previous) => (previous?.kind === 'cooldown' ? null : previous))
    }, 1000)
    return () => window.clearInterval(timer)
  }, [cooldownUntil])

  /** 校验并提交应用锁密码，处理冷却与错误提示。 */
  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault()
    if (!passcode.trim() || busy || cooldown > 0) return
    setBusy(true)
    setError(null)
    try {
      // 设置页保存密码时会 trim（electron/settings.ts 的 createAppLock(passcode.trim())），
      // 所以校验通过后也必须用 trim 过的值去比对，否则粘贴带首尾空格的密码会白白消耗一次尝试额度。
      const ok = await onUnlock(passcode.trim())
      if (!ok) {
        const next = failures + 1
        setPasscode('')
        if (next >= MAX_ATTEMPTS) {
          const until = Date.now() + COOLDOWN_SECONDS * 1000
          setFailures(0)
          setCooldownUntil(until)
          setNow(Date.now())
          writeLockState({ failures: 0, cooldownUntil: until })
          setError({ text: cooldownMessage(COOLDOWN_SECONDS), kind: 'cooldown' })
        } else {
          setFailures(next)
          writeLockState({ failures: next, cooldownUntil: 0 })
          setError({ text: attemptMessage(MAX_ATTEMPTS - next), kind: 'attempt' })
        }
        inputRef.current?.focus()
      } else {
        writeLockState({ failures: 0, cooldownUntil: 0 })
      }
    } catch (err) {
      // err 来自 IPC / SQLite，可能是英文技术字符串甚至带数据目录路径：原始信息只进日志，
      // 锁屏界面（未解锁）统一展示固定文案。
      console.error('[app-lock] 解锁失败', err)
      setPasscode('')
      setError({ text: t('解锁失败，请重试。'), kind: 'io' })
      inputRef.current?.focus()
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="app-lock-screen">
      <form className="app-lock-card" onSubmit={(event) => void submit(event)}>
        <span className="manual-kicker">THINREAD LOCK</span>
        <h1>{t('页边已锁定')}</h1>
        <p>{t('输入应用锁密码继续。密码只保存在本机；忘记后可以打开数据目录，删除 settings.json 里的 lock 字段再重启。')}</p>
        <Field
          ref={inputRef}
          type="password"
          value={passcode}
          onChange={(event) => setPasscode(event.target.value)}
          placeholder={cooldown > 0 ? waitMessage(cooldown) : t('应用锁密码')}
          autoFocus
          autoComplete="current-password"
          spellCheck={false}
          disabled={cooldown > 0}
        />
        {error ? <div className="inline-error" role="alert">{error.text}</div> : null}
        <Button type="submit" className="primary-button" disabled={busy || cooldown > 0 || !passcode.trim()}>
          {busy ? t('解锁中…') : cooldown > 0 ? waitMessage(cooldown) : t('解锁')}
        </Button>
        <Button
          type="button"
          className="text-button muted"
          onClick={() => {
            void bridge.openDataDir().catch((err: unknown) => {
              console.error('[app-lock] 打开数据目录失败', err)
              setError({ text: t('打开数据目录失败，请重试。'), kind: 'io' })
            })
          }}
        >
          {t('打开数据目录')}
        </Button>
      </form>
    </div>
  )
}
