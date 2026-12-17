import { app, ipcMain, shell } from 'electron'
import { listProviderModels } from '../ai/models.js'
import { createLanguageModel } from '../ai/provider.js'
import { tracedGenerateText } from '../ai/trace.js'
import { getActiveSettings, getProviderApiKey, getSettingsRecovery, getSettingsView, getAppLockEnabled, isDemoMode, saveSettings, setAppLockPasscode, verifyAppLockPasscode } from '../settings.js'
import type {
  TestResult } from '../../shared/types.js'
import {
  aiModelListArgs,
  appLockArgs,
  openReleaseArgs,
  settingsPatchArgs,
  verifyLockArgs } from '../../shared/ipc-schemas.js'
import { parseIpc } from '../ipc/parse.js'
/**
 * 「测试连接」失败时给用户看的那句话。
 *
 * 原来直接返回 `error.message`，SDK / fetch 抛上来的多是英文技术串（`fetch failed`、
 * `getaddrinfo ENOTFOUND api.xxx.com`、`401 Unauthorized`），渲染层再原样 toast 出来，
 * 中文用户既读不懂也不知道下一步做什么。这里按「网络层 → 鉴权 → 限流 → 服务端」的顺序
 * 映射成中文可行动文案；认不出的保留原文并加「连接失败：」前缀，至少说明是连通性环节。
 *
 * 只服务 settings:test 这一处返回结构，其它 handler 的错误文案各自整形（OPDS 走
 * `describeFetchFailure`，渲染层走 `src/lib/errors.ts` 的 `messageOf`）。
 */
function describeTestFailure(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error ?? '')
  const probe = raw.replace(/\s+/g, ' ').trim()
  if (!probe) return '连接失败：没有拿到错误信息。请检查 Base URL 与网络后重试。'
  if (/ECONNREFUSED/i.test(probe)) {
    return '连接被拒绝：服务端没有在这个地址/端口上监听。请检查 Base URL 是否正确、本地模型服务是否已启动。'
  }
  if (/ENOTFOUND|EAI_AGAIN/i.test(probe)) {
    return '域名解析失败：找不到这个 Base URL 的主机。请检查地址拼写和 DNS/代理设置。'
  }
  if (/ECONNRESET|EHOSTUNREACH|ENETUNREACH|ECONNABORTED/i.test(probe)) {
    return '连接中断：网络不稳定或被代理拦截。请检查网络与代理后重试。'
  }
  if (/ETIMEDOUT|ESOCKETTIMEDOUT|timeout|timed out/i.test(probe)) {
    return '连接超时：25 秒内没有收到响应。请检查网络、代理和 Base URL，或换一个更快的模型。'
  }
  if (/\b401\b|unauthorized|authentication|invalid.*(?:api.?key|token)/i.test(probe)) {
    return 'Key 无效或已过期（401）。请在设置里重新粘贴 API Key，并确认它属于选中的服务商。'
  }
  if (/\b403\b|forbidden|permission/i.test(probe)) {
    return '没有访问权限（403）。请确认这个 Key 有该模型的调用权限，或换一个有权限的模型。'
  }
  if (/\b429\b|rate.?limit|too many requests/i.test(probe)) {
    return '请求过于频繁（429）。服务商限流了，稍等一会儿再试。'
  }
  if (/(?:status|statuscode|code|http|response)[^\d]{0,12}5\d\d\b|internal server error|bad gateway|service unavailable/i.test(probe)) {
    return '服务商暂时不可用（5xx）。请稍后重试，或换一个模型/服务商。'
  }
  const trimmed = probe.length > 180 ? `${probe.slice(0, 180)}…` : probe
  return `连接失败：${trimmed}`
}
/** 注册应用系统IPC。 */
export function registerAppSystemIpc(ctx: { dataDir: string }): void {
  const { dataDir } = ctx
  ipcMain.handle('settings:get', () => getSettingsView())
  ipcMain.handle('settings:save', (_event, rawPatch: unknown) => {
    const [patch] = parseIpc('settings:save', settingsPatchArgs, [rawPatch])
    return saveSettings(patch)
  })
  ipcMain.handle('app:set-lock', (_event, rawPasscode: unknown) => {
    const [passcode] = parseIpc('app:set-lock', appLockArgs, [rawPasscode])
    return setAppLockPasscode(passcode ?? null)
  })
  ipcMain.handle('app:verify-lock', (_event, rawPasscode: unknown) => {
    const [passcode] = parseIpc('app:verify-lock', verifyLockArgs, [rawPasscode])
    return verifyAppLockPasscode(passcode)
  })
  ipcMain.handle('settings:test', async (): Promise<TestResult> => {
    const settings = getActiveSettings()
    if (settings.provider === 'demo') {
      return { ok: true, message: '演示模式工作正常。配置真实模型后可校验引用与生成质量。' }
    }
    try {
      const model = createLanguageModel(settings)
      const result = await tracedGenerateText(
        {
          step: 'settings-test',
          provider: settings.provider,
          model: settings.model,
          promptVersion: 'settings-test-v1' },
        {
          model,
          prompt: '只回复四个字：连接成功',
          maxOutputTokens: 20,
          abortSignal: AbortSignal.timeout(25_000) },
      )
      return { ok: true, message: `连接成功：${result.text.trim().slice(0, 40) || '模型已响应'}` }
    } catch (error) {
      return { ok: false, message: describeTestFailure(error) }
    }
  })
  ipcMain.handle('ai:list-models', async (_event, rawInput: unknown) => {
    const [input] = parseIpc('ai:list-models', aiModelListArgs, [rawInput])
    const provider = input?.provider ?? getActiveSettings().provider
    const apiKey = input?.apiKey?.trim() || getProviderApiKey(provider)
    return listProviderModels({
      provider,
      baseUrl: input?.baseUrl,
      apiKey: apiKey ?? undefined })
  })
  ipcMain.handle('app:info', () => ({
    version: app.getVersion(),
    dataDir,
    // 只判断 provider，避免启动时为了读 demo 标志去解密全部 Key。
    demo: isDemoMode(),
    lockEnabled: getAppLockEnabled(),
    settingsCorruptBackupPath: getSettingsRecovery().corruptBackupPath }))
  ipcMain.handle('app:check-update', async () => {
    const current = app.getVersion()
    const fallback = 'https://github.com/qweijiaq/ThinRead/releases'
    try {
      const response = await fetch('https://api.github.com/repos/qweijiaq/ThinRead/releases/latest', {
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'ThinRead' },
        signal: AbortSignal.timeout(12_000) })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const release = (await response.json()) as { tag_name?: unknown; html_url?: unknown }
      const raw = typeof release.tag_name === 'string' ? release.tag_name.replace(/^v/i, '') : ''
      /** 从版本字符串中提取数字段。 */
      const numbers = (value: string): number[] => value.split(/[^\d]+/).filter(Boolean).slice(0, 3).map(Number)
      const left = numbers(raw)
      const right = numbers(current)
      let hasUpdate = false
      for (let index = 0; index < 3; index += 1) {
        const a = left[index] ?? 0
        const b = right[index] ?? 0
        if (a !== b) {
          hasUpdate = a > b
          break
        }
      }
      return {
        current,
        latest: raw || null,
        hasUpdate: Boolean(raw) && hasUpdate,
        url: typeof release.html_url === 'string' ? release.html_url : fallback }
    } catch (error) {
      return {
        current,
        latest: null,
        hasUpdate: false,
        url: fallback,
        error: error instanceof Error ? error.message : String(error) }
    }
  })
  ipcMain.handle('app:open-release', async (_event, rawUrl: unknown) => {
    const [target] = parseIpc('app:open-release', openReleaseArgs, [rawUrl])
    if (!/^https:\/\/github\.com\/qweijiaq\/ThinRead(\/|$)/i.test(target)) {
      throw new Error('更新地址无效。')
    }
    await shell.openExternal(target)
  })
  ipcMain.handle('app:open-data', async () => {
    await shell.openPath(dataDir)
  })
}
