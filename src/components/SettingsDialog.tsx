import { Button } from './Controls.js'
import { CloseIcon } from './Icon.js'
import { bridge } from '../lib/bridge.js'
import { useEffect, useRef, useState, type JSX } from 'react'

import { PROVIDER_PRESETS } from '../../shared/types.js'
import type {
  AppInfo,
  GenerationMode,
  NotesLanguage,
  ProviderId,
  ReaderStyle,
  SettingsView,
  TestResult,
  VisionMode,
} from '../../shared/types.js'
import { t, useLocale } from '../lib/i18n.js'
import { useDialogFocus } from '../lib/useDialogFocus.js'
import { useOverlayClose } from '../hooks/useOverlayClose.js'
import { confirmDialog } from './ConfirmDialog.js'
import { WebDavPanel } from './WebDavPanel.js'
import { SettingsBackupSection } from './SettingsBackupSection.js'
import { SettingsGeneralSection } from './SettingsGeneralSection.js'
import { SettingsIntegrationsSection } from './SettingsIntegrationsSection.js'
import { SettingsLockSection } from './SettingsLockSection.js'
import { SettingsModelsSection } from './SettingsModelsSection.js'
import { SettingsSyncSection } from './SettingsSyncSection.js'
import { SettingsVersionSection } from './SettingsVersionSection.js'

interface SettingsDialogProps {
  open: boolean
  focusModels?: boolean
  settings: SettingsView
  appInfo: AppInfo | null
  theme: ReaderStyle['theme']
  onClose(): void
  onSaved(settings: SettingsView, options?: { silent?: boolean }): void
  onTestResult?(result: TestResult): void
  onThemeChange(theme: ReaderStyle['theme']): void
  onOpenManual(): void
  onOpenOnboarding(): void
  coreMode: boolean
  onToggleCoreMode(value: boolean): void
}

/** 设置草稿里参与「未保存改动」比对的全部字段（与 open 时灌入表单的来源一一对应）。 */
interface SettingsDraftShape {
  provider: ProviderId
  baseUrl: string
  model: string
  apiKey: string
  generationMode: GenerationMode
  notesLanguage: NotesLanguage
  visionMode: VisionMode
  notesModel: string
  composeModel: string
  labModel: string
  aiPricing: Record<string, { input: string; output: string }>
  aiBudgetEnabled: boolean
  aiBudgetMonthly: string
  readwiseToken: string
  qwenTtsKey: string
  qwenTtsBaseUrl: string
  qwenTtsModel: string
  qwenTtsVoiceA: string
  qwenTtsVoiceB: string
  qwenTtsVoiceEn: string
  qwenTtsPricePerK: string
  qwenTtsVoices: string[]
}

/** `settings.aiPricing` → 表单里的价格草稿（输入框是字符串），打开灌入与基线签名共用一处映射。 */
function pricingDraftOf(pricing: SettingsView['aiPricing']): Record<string, { input: string; output: string }> {
  return Object.fromEntries(
    Object.entries(pricing).map(([id, price]) => [
      id,
      {
        input: price.inputPerMTokens ? String(price.inputPerMTokens) : '',
        output: price.outputPerMTokens ? String(price.outputPerMTokens) : '',
      },
    ]),
  )
}

/**
 * 草稿签名：价格表先按键名排序再拼，其余字段按固定顺序 `JSON.stringify`。
 * 基线（打开时/保存成功后的取值）与当前表单各签一次，字符串相等即「没有未保存改动」。
 */
function draftSignatureOf(draft: SettingsDraftShape): string {
  const pricing = Object.keys(draft.aiPricing)
    .sort()
    .map((id) => `${id}:${draft.aiPricing[id]?.input ?? ''}:${draft.aiPricing[id]?.output ?? ''}`)
    .join(';')
  return JSON.stringify([
    draft.provider,
    draft.baseUrl,
    draft.model,
    draft.apiKey,
    draft.generationMode,
    draft.notesLanguage,
    draft.visionMode,
    draft.notesModel,
    draft.composeModel,
    draft.labModel,
    pricing,
    draft.aiBudgetEnabled,
    draft.aiBudgetMonthly,
    draft.readwiseToken,
    draft.qwenTtsKey.trim(),
    draft.qwenTtsBaseUrl,
    draft.qwenTtsModel,
    draft.qwenTtsVoiceA,
    draft.qwenTtsVoiceB,
    draft.qwenTtsVoiceEn,
    draft.qwenTtsPricePerK,
    draft.qwenTtsVoices,
  ])
}

/** 渲染设置对话框组件。 */
export function SettingsDialog({
  open,
  focusModels = false,
  settings,
  appInfo,
  theme,
  onClose,
  onSaved,
  onTestResult,
  onThemeChange,
  onOpenManual,
  onOpenOnboarding,
  coreMode,
  onToggleCoreMode,
}: SettingsDialogProps): JSX.Element | null {
  // 下面这组是「草稿」：参与未保存改动基线比对与 persist() 保存，全部留在父组件。
  const [provider, setProvider] = useState<ProviderId>(settings.provider)
  const [baseUrl, setBaseUrl] = useState(settings.baseUrl)
  const [model, setModel] = useState(settings.model)
  const [apiKey, setApiKey] = useState('')
  const [generationMode, setGenerationMode] = useState<GenerationMode>(settings.generationMode)
  const [notesLanguage, setNotesLanguage] = useState<NotesLanguage>(settings.notesLanguage)
  const [visionMode, setVisionMode] = useState<VisionMode>(settings.visionMode)
  const [notesModel, setNotesModel] = useState(settings.notesModel)
  const [composeModel, setComposeModel] = useState(settings.composeModel)
  const [labModel, setLabModel] = useState(settings.labModel)
  const [aiPricing, setAiPricing] = useState<Record<string, { input: string; output: string }>>({})
  const [aiBudgetEnabled, setAiBudgetEnabled] = useState(settings.aiBudgetEnabled)
  const [aiBudgetMonthly, setAiBudgetMonthly] = useState(String(settings.aiBudgetMonthlyCny || ''))
  const [readwiseToken, setReadwiseToken] = useState('')
  const [qwenTtsBaseUrl, setQwenTtsBaseUrl] = useState(settings.qwenTtsBaseUrl)
  const [qwenTtsModel, setQwenTtsModel] = useState(settings.qwenTtsModel)
  const [qwenTtsVoiceA, setQwenTtsVoiceA] = useState(settings.qwenTtsVoiceA)
  const [qwenTtsVoiceB, setQwenTtsVoiceB] = useState(settings.qwenTtsVoiceB)
  const [qwenTtsVoiceEn, setQwenTtsVoiceEn] = useState(settings.qwenTtsVoiceEn)
  const [qwenTtsPricePerK, setQwenTtsPricePerK] = useState(String(settings.qwenTtsPricePerK || ''))
  const [qwenTtsVoices, setQwenTtsVoices] = useState<string[]>(settings.qwenTtsVoices)
  // persist() 会带上它；已纳入草稿签名，改了 Key 直接关窗也会触发未保存确认。
  const [qwenTtsKey, setQwenTtsKey] = useState('')
  const [showAdvanced, setShowAdvanced] = useState(false)
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const [result, setResult] = useState<TestResult | null>(null)
  // 订阅语言切换：各分区子组件里的 `t()` 不会自己触发重渲染，靠父组件整棵重渲染刷新译文。
  useLocale()
  const dialogRef = useDialogFocus<HTMLDivElement>(open, () => void requestClose(), '.settings-body')
  const overlayClose = useOverlayClose(() => void requestClose())
  /**
   * 打开（或保存成功）那一刻的草稿签名：关闭路径统一与它比对，
   * 有未保存改动时先确认再关（与 ShareDialog 的 `draftBaselineRef` 同一思路，#11）。
   */
  const draftBaselineRef = useRef('')
  /** 「打开目录 / 打开外链」失败（#68）：这批按钮全部走主进程 IPC。 */
  const [pathError, setPathError] = useState<string | null>(null)

  /**
   * 统一的「打开路径 / 外链」入口（#68）。
   *
   * `openBackupsDir`/`openDataDir`/`openSyncFolder`/`openRelease` 原来都是裸的 `void bridge.xxx()`：
   * 失败时界面毫无反馈、控制台留一条 unhandled rejection，而 `openRelease` 在主进程还会校验
   * URL 白名单并抛错（`app:open-release`），是最常见的失败路径。界面只给本地化整句，
   * 原始错误留给 console。备份、同步、版本三个分区共用这一处，提示统一渲染在正文末尾。
   */
  async function openPath(run: () => Promise<unknown>): Promise<void> {
    setPathError(null)
    try {
      await run()
    } catch (error) {
      console.error('[settings] 打开路径失败', error instanceof Error ? error.message : String(error))
      setPathError(t('打开失败，请确认路径或链接是否有效。'))
    }
  }

  /** 当前表单值签名：与 `draftBaselineRef` 比对即「有没有未保存改动」。 */
  function currentDraftSignature(): string {
    return draftSignatureOf({
      provider,
      baseUrl,
      model,
      apiKey,
      generationMode,
      notesLanguage,
      visionMode,
      notesModel,
      composeModel,
      labModel,
      aiPricing,
      aiBudgetEnabled,
      aiBudgetMonthly,
      readwiseToken,
      qwenTtsKey,
      qwenTtsBaseUrl,
      qwenTtsModel,
      qwenTtsVoiceA,
      qwenTtsVoiceB,
      qwenTtsVoiceEn,
      qwenTtsPricePerK,
      qwenTtsVoices,
    })
  }

  /**
   * 关闭统一入口（Esc / 遮罩 / × / 取消按钮共用）：表单与打开时（或最近一次保存后）的
   * 基线不一致时先确认，避免改了模型/价格却一键关掉、改动静默丢失（#11）。
   */
  async function requestClose(): Promise<void> {
    if (currentDraftSignature() === draftBaselineRef.current) {
      onClose()
      return
    }
    const discard = await confirmDialog({
      title: t('设置尚未保存'),
      message: t('设置里还有未保存的修改，直接关闭会丢掉这些修改。确定关闭吗？'),
      confirmLabel: t('放弃修改并关闭'),
      cancelLabel: t('继续编辑'),
      danger: true,
    })
    if (discard) onClose()
  }

  useEffect(() => {
    if (!open) return
    setProvider(settings.provider)
    setBaseUrl(settings.baseUrl)
    setModel(settings.model)
    setApiKey('')
    setGenerationMode(settings.generationMode)
    setNotesLanguage(settings.notesLanguage)
    setVisionMode(settings.visionMode)
    setNotesModel(settings.notesModel)
    setComposeModel(settings.composeModel)
    setLabModel(settings.labModel)
    setAiPricing(pricingDraftOf(settings.aiPricing))
    setAiBudgetEnabled(settings.aiBudgetEnabled)
    setAiBudgetMonthly(String(settings.aiBudgetMonthlyCny || ''))
    setReadwiseToken('')
    setQwenTtsBaseUrl(settings.qwenTtsBaseUrl)
    setQwenTtsModel(settings.qwenTtsModel)
    setQwenTtsVoiceA(settings.qwenTtsVoiceA)
    setQwenTtsVoiceB(settings.qwenTtsVoiceB)
    setQwenTtsVoiceEn(settings.qwenTtsVoiceEn)
    setQwenTtsPricePerK(String(settings.qwenTtsPricePerK || ''))
    setQwenTtsVoices(settings.qwenTtsVoices)
    // 基线取「刚刚灌进表单的那组值」，与后续 `currentDraftSignature()` 同一套映射。
    draftBaselineRef.current = draftSignatureOf({
      provider: settings.provider,
      baseUrl: settings.baseUrl,
      model: settings.model,
      apiKey: '',
      generationMode: settings.generationMode,
      notesLanguage: settings.notesLanguage,
      visionMode: settings.visionMode,
      notesModel: settings.notesModel,
      composeModel: settings.composeModel,
      labModel: settings.labModel,
      aiPricing: pricingDraftOf(settings.aiPricing),
      aiBudgetEnabled: settings.aiBudgetEnabled,
      aiBudgetMonthly: String(settings.aiBudgetMonthlyCny || ''),
      readwiseToken: '',
      qwenTtsKey: '',
      qwenTtsBaseUrl: settings.qwenTtsBaseUrl,
      qwenTtsModel: settings.qwenTtsModel,
      qwenTtsVoiceA: settings.qwenTtsVoiceA,
      qwenTtsVoiceB: settings.qwenTtsVoiceB,
      qwenTtsVoiceEn: settings.qwenTtsVoiceEn,
      qwenTtsPricePerK: String(settings.qwenTtsPricePerK || ''),
      qwenTtsVoices: settings.qwenTtsVoices,
    })
    setQwenTtsKey('')
    setResult(null)
    // 只在打开设置时同步一次；保存/测试连接会更新 settings，不能因此重置正在编辑的表单和测试结果。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  useEffect(() => {
    if (!open || !focusModels) return
    const timer = window.setTimeout(() => {
      document.getElementById('settings-models')?.scrollIntoView({ block: 'start', behavior: 'auto' })
    }, 250)
    return () => window.clearTimeout(timer)
  }, [open, focusModels])

  if (!open) return null

  /** 变更服务商。 */
  function changeProvider(next: ProviderId): void {
    setProvider(next)
    const nextPreset = PROVIDER_PRESETS.find((item) => item.id === next)
    setBaseUrl(nextPreset?.baseUrl ?? '')
    setModel(nextPreset?.defaultModel ?? '')
    setApiKey('')
    // 模型列表与列表错误由 SettingsModelsSection 自行清空（它是那部分状态的属主）。
    setResult(null)
  }

  /** 持久化数据。 */
  async function persist(options: { silent?: boolean } = {}): Promise<SettingsView | null> {
    setSaving(true)
    try {
      const saved = await bridge.saveSettings({
        provider,
        baseUrl,
        model,
        generationMode,
        notesLanguage,
        visionMode,
        notesModel,
        composeModel,
        labModel,
        aiPricing: Object.fromEntries(
          Object.entries(aiPricing)
            .map(([id, price]) => [
              id,
              {
                inputPerMTokens: Math.max(0, Number(price.input) || 0),
                outputPerMTokens: Math.max(0, Number(price.output) || 0),
              },
            ] as const)
            .filter(([, price]) => price.inputPerMTokens > 0 || price.outputPerMTokens > 0),
        ),
        aiBudgetEnabled,
        aiBudgetMonthlyCny: Math.max(0, Number(aiBudgetMonthly) || 0),
        ...(readwiseToken.trim() ? { readwiseToken: readwiseToken.trim() } : {}),
        qwenTtsBaseUrl,
        qwenTtsModel,
        qwenTtsVoiceA,
        qwenTtsVoiceB,
        qwenTtsVoiceEn,
        qwenTtsPricePerK: Number(qwenTtsPricePerK) || 0,
        qwenTtsVoices,
        ...(qwenTtsKey.trim() ? { qwenTtsKey: qwenTtsKey.trim() } : {}),
        ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
      })
      onSaved(saved, { silent: options.silent === true })
      // 保存成功：当前表单就是新基线，之后直接关闭不该再确认。
      draftBaselineRef.current = currentDraftSignature()
      return saved
    } catch (error) {
      const next = { ok: false, message: error instanceof Error ? error.message : String(error) }
      setResult(next)
      if (options.silent) onTestResult?.(next)
      return null
    } finally {
      setSaving(false)
    }
  }

  /** 保存设置后测试当前 AI 配置连通性。 */
  async function test(): Promise<void> {
    // 测试连接会先保存当前设置；这里不弹“已切换到…”的提示，只提示测试结果。
    const saved = await persist({ silent: true })
    if (!saved) return
    setTesting(true)
    setResult(null)
    try {
      const next = await bridge.testConnection()
      setResult(next)
      onTestResult?.(next)
    } catch (error) {
      const next = { ok: false, message: error instanceof Error ? error.message : String(error) }
      setResult(next)
      onTestResult?.(next)
    } finally {
      setTesting(false)
    }
  }

  return (
    <>
      <div className="modal-backdrop" {...overlayClose}>
      <div
        ref={dialogRef}
        className="modal settings-drawer"
        role="dialog"
        aria-modal="true"
        aria-label={t('设置')}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="modal-head">
          <h2>{t('设置')}</h2>
          <Button type="button" className="icon-button" onClick={() => void requestClose()} aria-label={t('关闭')}>
            <CloseIcon />
          </Button>
        </div>

        <div className={`settings-body${showAdvanced ? ' show-advanced' : ''}`} tabIndex={-1}>
        <SettingsGeneralSection
          settings={settings}
          showAdvanced={showAdvanced}
          onToggleAdvanced={() => setShowAdvanced((value) => !value)}
          coreMode={coreMode}
          onToggleCoreMode={onToggleCoreMode}
          theme={theme}
          onThemeChange={onThemeChange}
          generationMode={generationMode}
          onGenerationModeChange={setGenerationMode}
          notesLanguage={notesLanguage}
          onNotesLanguageChange={setNotesLanguage}
          visionMode={visionMode}
          onVisionModeChange={setVisionMode}
          onOpenManual={onOpenManual}
        />

        <SettingsModelsSection
          open={open}
          settings={settings}
          provider={provider}
          baseUrl={baseUrl}
          model={model}
          apiKey={apiKey}
          notesModel={notesModel}
          composeModel={composeModel}
          labModel={labModel}
          aiPricing={aiPricing}
          aiBudgetEnabled={aiBudgetEnabled}
          aiBudgetMonthly={aiBudgetMonthly}
          setBaseUrl={setBaseUrl}
          setModel={setModel}
          setApiKey={setApiKey}
          setNotesModel={setNotesModel}
          setComposeModel={setComposeModel}
          setLabModel={setLabModel}
          setAiPricing={setAiPricing}
          setAiBudgetEnabled={setAiBudgetEnabled}
          setAiBudgetMonthly={setAiBudgetMonthly}
          changeProvider={changeProvider}
          onResult={setResult}
        />

        <SettingsIntegrationsSection
          settings={settings}
          readwiseToken={readwiseToken}
          setReadwiseToken={setReadwiseToken}
          qwenTtsBaseUrl={qwenTtsBaseUrl}
          setQwenTtsBaseUrl={setQwenTtsBaseUrl}
          qwenTtsModel={qwenTtsModel}
          setQwenTtsModel={setQwenTtsModel}
          qwenTtsVoiceA={qwenTtsVoiceA}
          setQwenTtsVoiceA={setQwenTtsVoiceA}
          qwenTtsVoiceB={qwenTtsVoiceB}
          setQwenTtsVoiceB={setQwenTtsVoiceB}
          qwenTtsVoiceEn={qwenTtsVoiceEn}
          setQwenTtsVoiceEn={setQwenTtsVoiceEn}
          qwenTtsPricePerK={qwenTtsPricePerK}
          setQwenTtsPricePerK={setQwenTtsPricePerK}
          qwenTtsVoices={qwenTtsVoices}
          setQwenTtsVoices={setQwenTtsVoices}
          qwenTtsKey={qwenTtsKey}
          setQwenTtsKey={setQwenTtsKey}
        />

        <SettingsLockSection settings={settings} onSaved={onSaved} />

        <SettingsBackupSection onOpenPath={(run) => void openPath(run)} />

        <SettingsSyncSection onOpenPath={(run) => void openPath(run)} />

        <WebDavPanel />

        {result ? <div className={`test-result ${result.ok ? 'ok' : 'fail'}`}>{result.message}</div> : null}

        <SettingsVersionSection appInfo={appInfo} onOpenPath={(run) => void openPath(run)} />

        {/* 「打开目录 / 打开外链」的失败提示（#68）：这几个按钮分散在备份、同步、更新和页脚，
            提示统一放在正文末尾，任何一处失败都能看到。 */}
        {pathError ? (
          <div className="inline-error" role="alert">
            {pathError}
          </div>
        ) : null}

        </div>

        <div className="modal-footer">
          <Button type="button" className="text-button muted" onClick={() => void openPath(() => bridge.openDataDir())}>
            {t('打开数据目录')}
          </Button>
          <Button type="button" className="text-button" onClick={onOpenManual}>
            {t('使用手册')}
          </Button>
          <Button type="button" className="text-button" onClick={onOpenOnboarding}>
            {t('新手引导')}
          </Button>
          <div className="modal-footer-actions">
            <Button type="button" className="ghost-button" onClick={() => void requestClose()}>
              {t('取消')}
            </Button>
            <Button type="button" className="ghost-button" onClick={() => void test()} disabled={testing || saving}>
              {testing ? t('测试中…') : t('测试连接')}
            </Button>
            <Button
              type="button"
              className="primary-button"
              onClick={() => {
                void persist().then((saved) => {
                  if (saved) onClose()
                })
              }}
              disabled={saving}
            >
              {saving ? t('保存中…') : t('保存')}
            </Button>
          </div>
        </div>

      </div>
      </div>
    </>
  )
}
