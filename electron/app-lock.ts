import crypto from 'node:crypto'

export interface AppLockRecord {
  salt: string
  hash: string
}

/**
 * 口令归一化只有一个入口：设置时 `settings.ts` 传的是 `passcode.trim()`，
 * 解锁时渲染层传的是**用户原始输入**（粘贴/输入法常带首尾空格）。
 * 两边不统一就会出现「设置成功却永远解锁失败」，只能手改 settings.json 才能救回来。
 */
export function normalizePasscode(passcode: unknown): string {
  return typeof passcode === 'string' ? passcode.trim() : ''
}

export function createAppLock(passcode: string): AppLockRecord {
  const normalized = normalizePasscode(passcode)
  // 空串/纯空格不该生成一条「看起来合法」的锁记录，否则别的调用路径会形成绕过。
  if (!isUsablePasscode(normalized)) throw new Error('应用锁密码至少 4 个字符。')
  const salt = crypto.randomBytes(16).toString('hex')
  const hash = crypto.scryptSync(normalized, salt, 64).toString('hex')
  return { salt, hash }
}

export function verifyAppLock(passcode: unknown, record: AppLockRecord | null | undefined): boolean {
  if (!record?.salt || !record.hash) return false
  const normalized = normalizePasscode(passcode)
  if (!normalized) return false
  try {
    const actual = crypto.scryptSync(normalized, record.salt, 64)
    const expected = Buffer.from(record.hash, 'hex')
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual)
  } catch {
    return false
  }
}

export function isUsablePasscode(passcode: string): boolean {
  return passcode.trim().length >= 4 && passcode.trim().length <= 128
}

/**
 * 主进程侧的失败退避。
 *
 * 渲染层 `AppLockScreen` 里的冷却可以被绕过——攻击者可以直接调 `app:verify-lock` 反复试，
 * 而最短允许 4 位口令（数字 PIN 只有 10^4 种）。所以暴力破解成本必须由主进程自己撑住：
 * 连续失败达到阈值后按指数退避，成功一次就清零。
 */
const THROTTLE_AFTER_FAILURES = 5
const THROTTLE_BASE_DELAY_MS = 1_000
const THROTTLE_MAX_DELAY_MS = 5 * 60_000

let lockFailures = 0
let lockBlockedUntil = 0

/** 改口令/关闭应用锁后重置，避免上一次的失败计数误伤新口令。 */
export function resetAppLockThrottle(): void {
  lockFailures = 0
  lockBlockedUntil = 0
}

/** 失败次数与冷却截止时间；仅用于日志和测试观察。 */
export function appLockThrottleState(): { failures: number; blockedUntil: number } {
  return { failures: lockFailures, blockedUntil: lockBlockedUntil }
}

/**
 * 带退避的应用锁校验。冷却期内直接抛错（渲染层会把 message 原样显示给用户），
 * `passcode` 来自渲染进程，非字符串按一次失败计。
 */
export function verifyAppLockGuarded(
  passcode: unknown,
  record: AppLockRecord | null | undefined,
  now = Date.now(),
): boolean {
  if (!record?.salt || !record.hash) return false
  if (now < lockBlockedUntil) {
    throw new Error(`尝试次数过多，请 ${Math.ceil((lockBlockedUntil - now) / 1000)} 秒后再试。`)
  }
  if (typeof passcode === 'string' && verifyAppLock(passcode, record)) {
    lockFailures = 0
    lockBlockedUntil = 0
    return true
  }
  lockFailures += 1
  if (lockFailures >= THROTTLE_AFTER_FAILURES) {
    const delay = Math.min(
      THROTTLE_MAX_DELAY_MS,
      THROTTLE_BASE_DELAY_MS * 2 ** (lockFailures - THROTTLE_AFTER_FAILURES),
    )
    lockBlockedUntil = now + delay
  }
  return false
}

