import { getLocale, t } from './i18n.js'

interface FriendlyError {
  test: RegExp
  zh: string
  en: string
}

const FRIENDLY: FriendlyError[] = [
  {
    // 状态码加 `\b` 边界：否则 "timeout after 14010ms"、"status_code: 40199" 这类数字串
    // 也会被当成 API Key 失效。`token` 收窄为 access token / token 后紧跟 invalid|expired，
    // 避免把 "Invalid request: max_tokens" 误报成密钥问题。
    test: /invalid.*(?:api.?key|secret|access.?token|token.{0,4}(?:invalid|expired))|unauthorized|\b401\b|authentication|鉴权|密钥/i,
    zh: 'API Key 无效或已过期。请打开设置 → 模型服务重新填写，并点「测试连接」。',
    en: 'The API key is invalid or expired. Open Settings → Model provider, enter it again, and test the connection.',
  },
  {
    // 403 与 401 是两件事：Key 本身有效、只是没这个模型的权限/账号被限。旧表里 403 会落到
    // 下面 `unauthorized` 之外的兜底，把 SDK 英文原文直接给用户。不用裸 `permission denied`
    // 做判据 —— 那是 EACCES 文件权限错误的标准文案，会把「没有写入权限」误报成模型权限。
    test: /\b403\b|forbidden|没有访问权限|权限不足/i,
    zh: '没有访问权限（403）。请确认这个 Key 有该模型的调用权限，或换一个有权限的模型。',
    en: 'Access denied (403). Check that this key may call the model, or switch to a model you can access.',
  },
  {
    test: /insufficient|quota|balance|\b402\b|余额不足|额度|欠费/i,
    zh: '模型账户余额或额度不足。请到服务商控制台充值/检查额度。',
    en: 'The model account has insufficient balance or quota. Check the provider console.',
  },
  {
    test: /model.*(?:not found|does not exist|unsupported)|unknown model|模型不存在|\b404\b/i,
    zh: '当前模型不可用。请在设置里刷新模型列表，或换一个模型。',
    en: 'The model is unavailable. Refresh the model list in Settings or choose another model.',
  },
  {
    test: /rate.?limit|too many requests|请求过于频繁|\b429\b/i,
    zh: '请求过于频繁，服务商限流了。稍等一会儿再试，或换一个模型。',
    en: 'The provider is rate limiting requests. Wait a moment and retry, or switch models.',
  },
  {
    // 5xx 必须带上下文才算：裸 `\b5\d\d\b` 会把 "timeout after 500 ms"、"重试 500 次" 判成服务端错误。
    // 只认「状态码位置」（status/code/HTTP/response 后面紧跟的数字）或 5xx 的固定英文短语。
    test: /(?:status|statuscode|code|http|response)[^\d]{0,12}5\d\d\b|\b5\d\d\b\s*(?:internal server error|bad gateway|service unavailable|gateway time-?out)|internal server error|bad gateway|service unavailable/i,
    zh: '服务商返回服务端错误（5xx）。先重试一次；持续失败请稍后再试或换一个模型/服务商。',
    en: 'The provider returned a server error (5xx). Retry once; if it persists, wait and try another model or provider.',
  },
  {
    test: /context.*(?:length|window)|maximum.*token|too many tokens|上下文.*(?:长度|超)/i,
    zh: '本章内容超过模型上下文。请改用「快速」档、缩短章节，或换上下文更大的模型。',
    en: 'This chapter exceeds the model context. Try Fast mode, shorten the chapter, or use a larger-context model.',
  },
  {
    // 系统级网络错误码排在通用 timeout 之前：`ETIMEDOUT` / `ECONNREFUSED` 说的是「连不上」，
    // 而「模型响应超时」暗示模型太慢——判反了会让用户去换模型，而不是去查 Base URL。
    test: /ECONNREFUSED|ECONNRESET|EHOSTUNREACH|ENETUNREACH|ECONNABORTED/i,
    zh: '连接失败：连不上服务器。请检查网络、代理和 Base URL 是否正确（本地服务请确认已启动）。',
    en: 'Connection failed: the server is unreachable. Check your network, proxy, and base URL (and that a local server is running).',
  },
  {
    // DNS 失败单独一类：地址拼错、公司网络拦 DNS、代理没开，处置方式与「端口不通」不同。
    test: /ENOTFOUND|EAI_AGAIN/i,
    zh: '连接失败：域名解析不了。请检查 Base URL 的拼写、DNS 或代理设置。',
    en: 'Connection failed: the domain could not be resolved. Check the base URL spelling, DNS, or proxy settings.',
  },
  {
    test: /ETIMEDOUT|ESOCKETTIMEDOUT/i,
    zh: '连接超时：网络或 Base URL 可能不通。请检查代理与地址后重试。',
    en: 'Connection timed out: the network or base URL may be unreachable. Check the proxy and URL, then retry.',
  },
  {
    test: /timeout|timed?\s*out|超时/i,
    zh: '模型响应超时。请重试，或换一个更快的模型/更小的章节范围。',
    en: 'The model timed out. Retry, use a faster model, or work on a smaller chapter.',
  },
  {
    test: /fetch failed|network|ECONN|ENOTFOUND|socket|连接失败/i,
    zh: '网络连接失败。请检查 Base URL、代理和网络后重试。',
    en: 'Network request failed. Check the base URL, proxy, and connection, then retry.',
  },
  {
    // 图片/视觉规则放在最后，且要求「明确说不支持」的上下文：多模态请求超时、带图上传
    // 失败（"fetch failed for image ..."）里也常含 image，宽泛匹配会把真实原因判反。
    test: /(?:does\s+not\s+support|not\s+support|unsupported|invalid).{0,30}(?:image|vision|multimodal)|(?:image|vision|multimodal).{0,30}(?:not\s+support|unsupported|invalid|media.?type)/i,
    zh: '当前模型不支持图片输入。请在设置 → 图片理解里关闭图片，或换一个视觉模型。',
    en: 'The model does not support image input. Turn off image understanding in Settings or use a vision model.',
  },
]

/** 抛出的东西完全不可读时的兜底文案（正常情况到不了这里）。 */
const EMPTY_ERROR_ZH = '操作失败，但没有拿到错误信息。请重试；如果反复出现，请查看日志。'

/**
 * 从任意抛出物里取原始文案。
 * 本文件是全应用统一的错误展示入口（App.tsx 与各 hooks/组件共 30+ 处调用），而抛出物并不
 * 总是 `Error`：Electron IPC 在渲染侧 reject 出来的是纯对象（`{ message, code }`），第三方
 * SDK 也可能 `Promise.reject('...')`。旧实现只认 `Error`、其余一律 `String(error)`，纯对象会
 * 退化成 "[object Object]"、`null`/`undefined` 变成 "null"，真实原因被吞掉，下面的 FRIENDLY
 * 规则也全部失效。
 */
function rawMessage(error: unknown): string {
  if (typeof error === 'string') return error
  if (error instanceof Error) return error.message || error.name
  if (error && typeof error === 'object') {
    const record = error as Record<string, unknown>
    for (const key of ['message', 'error', 'reason', 'detail'] as const) {
      const value = record[key]
      if (typeof value === 'string' && value.trim()) return value
      if (value instanceof Error && value.message) return value.message
    }
    try {
      // 兜底给出结构化内容，至少能看出是什么对象；循环引用 / BigInt 会抛，落到下面的空串。
      const json = JSON.stringify(error)
      if (json && json !== '{}' && json !== '[]') return json
    } catch {
      // ignore
    }
    return ''
  }
  if (error === undefined || error === null) return ''
  return String(error)
}

/**
 * Electron 的 IPC 包装前缀。渲染进程调主进程、主进程再调 SDK 时会出现嵌套包装
 * （`Error invoking remote method 'notes:generate': Error invoking remote method 'x': Error: …`），
 * 只剥一层会残留前缀，既污染兜底展示文本，也可能让 FRIENDLY 规则错位匹配。
 */
const IPC_PREFIX = /^Error invoking remote method '[^']+': (Error: )?/

/** 反复剥离嵌套前缀；上限只是防御异常输入（前缀不可能真的嵌套几十层）。 */
function stripIpcPrefix(value: string): string {
  let current = value
  for (let depth = 0; depth < 8; depth += 1) {
    const next = current.replace(IPC_PREFIX, '')
    if (next === current) break
    current = next
  }
  return current
}

/** 去掉 Electron IPC 包装前缀，把常见技术错误翻译成下一步能做什么。 */
export function messageOf(error: unknown): string {
  const raw = rawMessage(error)
  const message = stripIpcPrefix(raw).trim()
  if (!message) return getLocale() === 'zh' ? EMPTY_ERROR_ZH : t(EMPTY_ERROR_ZH)
  // 规则里大量形如 `invalid.*(api.?key)` 的 `.*` / `.{0,30}`，在没有 `s`(dotAll) 标志时会在
  // 换行处停止。provider SDK 与 Electron IPC 转上来的消息经常是多行的（`Error: Request failed
  // \n  status: 429`、JSON body 里的缩进），直接匹配会落到兜底分支、把技术堆栈原样抛给用户。
  // 统一把空白折成单空格再匹配，等价于给所有规则加 `s` 且不改变返回给用户的原始 message。
  const probe = message.replace(/\s+/g, ' ')
  for (const rule of FRIENDLY) {
    if (rule.test.test(probe)) return getLocale() === 'en' ? rule.en : rule.zh
  }
  return getLocale() === 'zh' ? message : t(message)
}

/**
 * 「用户取消」与「真失败」必须分开：取消走中性提示，失败才是红色错误。
 * 主进程用文案表示取消（AbortError、limiter/retry 的「请求已取消」、book-compose 的「合并已取消」），
 * 经 IPC 转上来还会带 `Error invoking remote method ...` 前缀，所以同时看 name 与 message。
 */
export function isCancellationError(err: unknown): boolean {
  if (err instanceof Error && err.name === 'AbortError') return true
  const message = (err instanceof Error ? err.message : String(err)).toLowerCase()
  return message.includes('取消') || message.includes('cancel') || message.includes('abort')
}
