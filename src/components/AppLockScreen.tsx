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
  const [error, setError] = useState<string | null>(null)
  const [failures, setFailures] = useState(initial.failures)
  const [cooldownUntil, setCooldownUntil] = useState(initial.cooldownUntil)
  const [now, setNow] = useState(() => Date.now())
  const cooldown = Math.max(0, Math.ceil((cooldownUntil - now) / 1000))

  useEffect(() => {
    if (cooldownUntil <= Date.now()) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [cooldownUntil])

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault()
    if (!passcode.trim() || busy || cooldown > 0) return
    setBusy(true)
    setError(null)
    try {
      const ok = await onUnlock(passcode)
      if (!ok) {
        const next = failures + 1
        setPasscode('')
        if (next >= MAX_ATTEMPTS) {
          const until = Date.now() + COOLDOWN_SECONDS * 1000
          setFailures(0)
          setCooldownUntil(until)
          setNow(Date.now())
          writeLockState({ failures: 0, cooldownUntil: until })
          setError(`${t('尝试次数过多，请')} ${COOLDOWN_SECONDS} ${t('秒后再试。')}`)
        } else {
          setFailures(next)
          writeLockState({ failures: next, cooldownUntil: 0 })
          setError(`${t('密码不对，请再试一次。')}${MAX_ATTEMPTS - next <= 2 ? ` ${t('还可以尝试')} ${MAX_ATTEMPTS - next} ${t('次尝试。')}` : ''}`)
        }
        inputRef.current?.focus()
      } else {
        writeLockState({ failures: 0, cooldownUntil: 0 })
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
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
        {error ? <div className="inline-error" role="alert">{error}</div> : null}
        <button type="submit" className="primary-button" disabled={busy || cooldown > 0 || !passcode.trim()}>
          {busy ? t('解锁中…') : cooldown > 0 ? `${t('请等待')} ${cooldown}s` : t('解锁')}
        </button>
        <button type="button" className="text-button muted" onClick={() => void bridge.openDataDir()}>
          {t('打开数据目录')}
        </button>
      </form>
    </div>
  )
}
