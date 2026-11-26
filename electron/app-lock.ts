import crypto from 'node:crypto'

/**
 * KDF 参数随记录一起持久化。
 *
 * 原来 `Records` 里只存 salt/hash，成本参数完全依赖 Node 的隐式默认值：Node 调整默认
 * N/r/p、或将来想提高强度时，历史记录就再也验证不通过 —— 用户被永久锁在应用外
 * （数据还在，但要手改 settings.json 才能救回来，体验等同丢数据）。
 * `params` 可缺省：老记录按 `DEFAULT_SCRYPT_PARAMS` 校验，保持向后兼容。
 */
export interface AppLockScryptParams {
  algo: 'scrypt'
  n: number
  r: number
  p: number
  keyLength: number
}

export interface AppLockRecord {
  salt: string
  hash: string
  params?: AppLockScryptParams
}

const SALT_BYTES = 16
const KEY_LENGTH = 64

/** 与 Node 当前默认值一致；显式写下来，升级成本参数时才不会把老记录锁死。 */
const DEFAULT_SCRYPT_PARAMS: AppLockScryptParams = {
  algo: 'scrypt',
  n: 16_384,
  r: 8,
  p: 1,
  keyLength: KEY_LENGTH,
}

/** 记录里的参数可能被手改成任意值：越界/非整数一律退回默认，避免 `scryptSync` 直接抛错。 */
function scryptParamsOf(record: AppLockRecord): AppLockScryptParams {
  const params = record.params
  if (!params || params.algo !== 'scrypt') return DEFAULT_SCRYPT_PARAMS
  const valid =
    Number.isInteger(params.n) && params.n >= 1024 && params.n <= 1_048_576 &&
    Number.isInteger(params.r) && params.r >= 1 && params.r <= 32 &&
    Number.isInteger(params.p) && params.p >= 1 && params.p <= 16 &&
    Number.isInteger(params.keyLength) && params.keyLength >= 32 && params.keyLength <= 128
  return valid
    ? { algo: 'scrypt', n: params.n, r: params.r, p: params.p, keyLength: params.keyLength }
    : DEFAULT_SCRYPT_PARAMS
}

function derive(passcode: string, salt: string, params: AppLockScryptParams): Buffer {
  return crypto.scryptSync(passcode, salt, params.keyLength, { N: params.n, r: params.r, p: params.p })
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
  const salt = crypto.randomBytes(SALT_BYTES).toString('hex')
  const hash = derive(normalized, salt, DEFAULT_SCRYPT_PARAMS).toString('hex')
  return { salt, hash, params: DEFAULT_SCRYPT_PARAMS }
}

export function verifyAppLock(passcode: unknown, record: AppLockRecord | null | undefined): boolean {
  if (!record?.salt || !record.hash) return false
  const normalized = normalizePasscode(passcode)
  if (!normalized) return false
  const params = scryptParamsOf(record)
  try {
    const actual = derive(normalized, record.salt, params)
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

