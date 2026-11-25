import { useEffect, useRef, useState, type FormEvent, type JSX } from 'react'

import { bridge } from '../lib/bridge.js'
import { t, useLocale } from '../lib/i18n.js'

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

function writeLockState(state: LockState): void {
  try {
    localStorage.setItem(LOCK_STATE_KEY, JSON.stringify(state))
  } catch {
    // localStorage 不可用时退化为内存态。
  }
}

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
          setError({
            text: `${t('尝试次数过多，请')} ${COOLDOWN_SECONDS} ${t('秒后再试。')}`,
            kind: 'cooldown',
          })
        } else {
          setFailures(next)
          writeLockState({ failures: next, cooldownUntil: 0 })
          setError({
            text: `${t('密码不对，请再试一次。')}${MAX_ATTEMPTS - next <= 2 ? ` ${t('还可以尝试')} ${MAX_ATTEMPTS - next} ${t('次尝试。')}` : ''}`,
            kind: 'attempt',
          })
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
        <input
          ref={inputRef}
          type="password"
          value={passcode}
          onChange={(event) => setPasscode(event.target.value)}
          placeholder={cooldown > 0 ? `${t('请等待')} ${cooldown} ${t('秒')}` : t('应用锁密码')}
          autoFocus
          autoComplete="current-password"
          spellCheck={false}
          disabled={cooldown > 0}
        />
        {error ? <div className="inline-error" role="alert">{error.text}</div> : null}
        <button type="submit" className="primary-button" disabled={busy || cooldown > 0 || !passcode.trim()}>
          {busy ? t('解锁中…') : cooldown > 0 ? `${t('请等待')} ${cooldown}s` : t('解锁')}
        </button>
        <button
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
        </button>
      </form>
    </div>
  )
}
