import { ModelField } from './ModelField.js'
import { Button, Field } from './Controls.js'
import { Checkbox } from './Checkbox.js'
import { useEffect, useRef, useState, type Dispatch, type JSX, type SetStateAction } from 'react'

import { AI_PRICING_REFERENCE_DATE, PROVIDER_PRESETS } from '../../shared/types.js'
import type { ProviderId, SettingsView, TestResult } from '../../shared/types.js'
import { bridge } from '../lib/bridge.js'
import { t } from '../lib/i18n.js'
import { groupDigits } from '../lib/text-format.js'
import { Icon } from './icons.js'
import { Select } from './Select.js'
import type { PricingDraft } from './settingsFormat.js'

/**
 * 新手上手推荐：只标国内可直连、开箱即用的两家作为首推，Anthropic 标「推荐」是因为
 * 长文读薄质量稳定、但需要海外网络。其余厂商保持中性，避免 11 个厂商都挂徽标反而等于没推荐。
 */
const RECOMMENDED_PROVIDERS: Partial<Record<ProviderId, string>> = {
  deepseek: '首推',
  zhipu: '首推',
  moonshot: '推荐',
  anthropic: '推荐',
}

/**
 * 演示模式下的「一键快选」卡片（#4）：从「配置真实模型」进来时服务商还停在演示模式，
 * 让用户自己在 11 个厂商里翻一遍是转化断崖。点一下就展开对应表单。
 * 只存中文源文，翻译在使用点做。
 */
const QUICK_PICKS: ReadonlyArray<{ id: ProviderId; title: string; note: string }> = [
  { id: 'deepseek', title: 'DeepSeek', note: '国内直连，注册即送额度' },
  { id: 'zhipu', title: '智谱 GLM', note: '国内直连，中文长文稳' },
  { id: 'ollama', title: '本地 Ollama', note: '免费，书和笔记不出设备' },
  { id: 'openai', title: 'OpenAI', note: '其他 OpenAI 兼容服务从这里改 Base URL' },
]

interface SettingsModelsSectionProps {
  open: boolean
  settings: SettingsView
  provider: ProviderId
  baseUrl: string
  model: string
  apiKey: string
  notesModel: string
  composeModel: string
  labModel: string
  aiPricing: PricingDraft
  aiBudgetEnabled: boolean
  aiBudgetMonthly: string
  setBaseUrl: Dispatch<SetStateAction<string>>
  setModel: Dispatch<SetStateAction<string>>
  setApiKey: Dispatch<SetStateAction<string>>
  setNotesModel: Dispatch<SetStateAction<string>>
  setComposeModel: Dispatch<SetStateAction<string>>
  setLabModel: Dispatch<SetStateAction<string>>
  setAiPricing: Dispatch<SetStateAction<PricingDraft>>
  setAiBudgetEnabled: Dispatch<SetStateAction<boolean>>
  setAiBudgetMonthly: Dispatch<SetStateAction<string>>
  /** 父组件的「换服务商」：只动参与脏值基线/保存的字段（provider、baseUrl、model、apiKey、result）。 */
  changeProvider(next: ProviderId): void
  /** 结果条渲染在正文末尾（父组件），这里只负责写入。 */
  onResult(result: TestResult | null): void
}

/** 渲染设置模型区块组件。 */
export function SettingsModelsSection({
  open,
  settings,
  provider,
  baseUrl,
  model,
  apiKey,
  notesModel,
  composeModel,
  labModel,
  aiPricing,
  aiBudgetEnabled,
  aiBudgetMonthly,
  setBaseUrl,
  setModel,
  setApiKey,
  setNotesModel,
  setComposeModel,
  setLabModel,
  setAiPricing,
  setAiBudgetEnabled,
  setAiBudgetMonthly,
  changeProvider,
  onResult,
}: SettingsModelsSectionProps): JSX.Element {
  const [availableModels, setAvailableModels] = useState<string[]>([])
  const [modelListLoading, setModelListLoading] = useState(false)
  const [detectingLocal, setDetectingLocal] = useState(false)
  const [modelListError, setModelListError] = useState<string | null>(null)
  /** 「模型」入口的两种形态：下拉选择 / 手输自定义 ID（#4）。 */
  const [customModel, setCustomModel] = useState(false)
  /** API Key 明文显隐（#4）：盲贴时看不见前缀空格与换行，这是配置失败最常见的原因。 */
  const [showKey, setShowKey] = useState(false)
  /** 「复制链接」的成功态闪一下：复制是静默动作，没有反馈就分不清点没点到。 */
  const [keyUrlCopied, setKeyUrlCopied] = useState(false)
  // 模型列表请求的序号：自动刷新（打开 / 切服务商）与手动刷新会并发，响应顺序没有保证，
  // 只有最新一次允许落盘，否则会显示上一个服务商的列表（#149）。
  const modelListSeqRef = useRef(0)

  const preset = PROVIDER_PRESETS.find((item) => item.id === provider)
  const priceModels = [...new Set([model, notesModel, composeModel, labModel].map((value) => value.trim()).filter((value) => value && value !== 'demo'))]
  const modelOptions = [
    ...new Set(
      [
        ...availableModels,
        ...(preset?.suggestedModels ?? []),
        model,
        notesModel,
        composeModel,
        labModel,
      ]
        .map((value) => value.trim())
        .filter((value) => value && value !== 'demo'),
    ),
  ]

  /** 刷新模型。 */
  async function refreshModels(manual = false): Promise<void> {
    const seq = ++modelListSeqRef.current
    if (provider === 'demo') {
      setAvailableModels([])
      setModelListError(null)
      return
    }
    setModelListLoading(true)
    if (manual) setModelListError(null)
    try {
      const result = await bridge.listAiModels({
        provider,
        baseUrl,
        apiKey: apiKey.trim() || undefined,
      })
      // 晚到的旧响应（切服务商前发出的那次）直接丢弃，不再覆盖新服务商的列表与错误。
      if (seq !== modelListSeqRef.current) return
      setAvailableModels(result.models)
      setModelListError(result.error ?? null)
      if (manual && result.models.length > 0) {
        onResult({ ok: true, message: `${t('已读取')} ${result.models.length} ${t('个可用模型。')}` })
      }
    } catch (error) {
      if (seq !== modelListSeqRef.current) return
      setModelListError(error instanceof Error ? error.message : String(error))
    } finally {
      if (seq === modelListSeqRef.current) setModelListLoading(false)
    }
  }

  /** 检测本地模型。 */
  async function detectLocalModels(): Promise<void> {
    setDetectingLocal(true)
    onResult(null)
    try {
      const found = await bridge.detectLocalModels()
      if (found.ollama.length > 0) {
        // 只切 provider，baseUrl 交给 `changeProvider()` 按 PROVIDER_PRESETS 填：
        // 这里原来另写一份 `http://127.0.0.1:11434/v1`，与预设里的 `localhost` 不一致，
        // 两处漂移时「检测到本机模型」会用一条预设之外的地址去请求（#239）。
        changeProviderWithListReset('ollama')
        setModel(found.ollama[0]!)
        setAvailableModels(found.ollama)
        onResult({
          ok: true,
          message: `${t('检测到本机 Ollama，共')} ${found.ollama.length} ${t('个模型。')}`,
        })
      } else if (found.lmstudio.length > 0) {
        changeProviderWithListReset('lmstudio')
        setModel(found.lmstudio[0]!)
        setAvailableModels(found.lmstudio)
        onResult({
          ok: true,
          message: `${t('检测到本机 LM Studio，共')} ${found.lmstudio.length} ${t('个模型。')}`,
        })
      } else {
        onResult({ ok: false, message: t('没有检测到本机 Ollama 或 LM Studio。') })
      }
    } catch (error) {
      onResult({ ok: false, message: error instanceof Error ? error.message : String(error) })
    } finally {
      setDetectingLocal(false)
    }
  }

  /** 换服务商：模型列表与错误是本地状态，先就地清空；基线字段交给父组件。 */
  function changeProviderWithListReset(next: ProviderId): void {
    setAvailableModels([])
    setModelListError(null)
    changeProvider(next)
  }

  /**
   * 复制获取 Key 的地址。
   *
   * 点链接会开系统浏览器（外壳 `setWindowOpenHandler` → `shell.openExternal`），但在
   * 内嵌/受限环境里 `window.open` 可能被拦；给一个走 IPC 剪贴板的兜底入口，用户仍能拿到地址。
   */
  async function copyKeyUrl(url: string): Promise<void> {
    try {
      await bridge.copyText(url)
      setKeyUrlCopied(true)
      window.setTimeout(() => setKeyUrlCopied(false), 1800)
    } catch (error) {
      onResult({ ok: false, message: error instanceof Error ? error.message : String(error) })
    }
  }

  useEffect(() => {
    if (!open) return
    if (provider === 'demo') {
      setAvailableModels([])
      setModelListError(null)
      return
    }
    const canQuery =
      settings.apiKeyConfigured ||
      provider === 'ollama' ||
      provider === 'lmstudio' ||
      provider === 'openrouter' ||
      provider === 'opencode' ||
      provider === 'opencode-go' ||
      provider === 'opendesign'
    if (canQuery) void refreshModels(false)
    // 只在打开设置或切换服务商时自动读取，避免输入 Base URL 时反复请求。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, provider])

  return (
    <>
      {/* 演示模式下的「一键快选」（#4）：正在看示例结果的人想换真实模型时，
          不必先在 13 个厂商里挑。点一下直接切到对应表单，Key 获取链接就在下面。 */}
      {provider === 'demo' ? (
        <div className="form-row">
          <label>{t('从哪个模型开始？')}</label>
          <div className="provider-quick-picks">
            {QUICK_PICKS.map((item) => (
              <Button
                key={item.id}
                type="button"
                className="provider-quick-pick"
                onClick={() => changeProviderWithListReset(item.id)}
              >
                <strong>{t(item.title)}</strong>
                <span>{t(item.note)}</span>
              </Button>
            ))}
          </div>
        </div>
      ) : null}
      <div className="form-row" id="settings-models">
        <label>
          {t('模型服务')}
          {preset && RECOMMENDED_PROVIDERS[preset.id] ? (
            <span className="provider-badge">{t(RECOMMENDED_PROVIDERS[preset.id]!)}</span>
          ) : null}
        </label>
        <Select
          value={provider}
          onChange={(value) => changeProviderWithListReset(value as ProviderId)}
          ariaLabel={t('模型服务')}
          options={PROVIDER_PRESETS.map((item) => ({
            value: item.id,
            // 常用厂商在选项里也带上推荐标记：下拉一开就知道先试哪个，不用逐个点开看。
            label: RECOMMENDED_PROVIDERS[item.id]
              ? `${t(item.label)} · ${t(RECOMMENDED_PROVIDERS[item.id]!)}`
              : t(item.label),
          }))}
        />
        <p className="field-hint field-hint-steps">
          {t('三步接入：1 去官网获取 Key → 2 粘贴到下方 API Key → 3 点「测试连接」并保存。')}
        </p>
        {preset?.hint ? <p className="field-hint">{t(preset.hint)}</p> : null}
      </div>

      {provider !== 'demo' ? (
        <>
          <div className="form-row">
            <label>Base URL</label>
            <Field
              value={baseUrl}
              onChange={(event) => setBaseUrl(event.target.value)}
              placeholder={preset?.baseUrl || 'https://…/v1'}
              spellCheck={false}
            />
          </div>

          <div className="form-row">
            <label>{t('模型')}</label>
            {/* 只呈现一个入口（#4）：默认是可搜索下拉；点「自定义模型 ID」换成文本输入，
                两态互斥，不再出现「左右两个模型框到底填哪个」的困惑。 */}
            {customModel ? (
              <Field
                value={model}
                onChange={(event) => setModel(event.target.value)}
                placeholder={t('模型 ID')}
                spellCheck={false}
                autoFocus
              />
            ) : (
              <Select
                value={model}
                onChange={setModel}
                ariaLabel={t('选择模型')}
                placeholder={t('选择模型…')}
                searchable
                searchPlaceholder={t('搜索模型…')}
                options={modelOptions.map((id) => ({ value: id, label: id }))}
              />
            )}
            <div className="model-list-tools">
              <Button
                type="button"
                className="text-button"
                onClick={() => setCustomModel((value) => !value)}
              >
                {customModel ? t('从列表中选择') : t('自定义模型 ID')}
              </Button>
              <Button
                type="button"
                className="text-button"
                onClick={() => void refreshModels(true)}
                disabled={modelListLoading}
              >
                {modelListLoading ? t('正在读取模型…') : t('从服务刷新模型列表')}
              </Button>
              <Button
                type="button"
                className="text-button"
                onClick={() => void detectLocalModels()}
                disabled={detectingLocal}
              >
                {detectingLocal ? t('正在检测…') : t('检测本机模型')}
              </Button>
              <span className="field-hint">
                {modelListError
                  ? modelListError
                  : availableModels.length > 0
                    ? `${t('已读取')} ${availableModels.length} ${t('个模型；也可以直接输入任意模型 ID。')}`
                    : t('可以直接输入模型 ID；配置 Key 后可读取完整列表。')}
              </span>
            </div>
          </div>

          <div className="form-row">
            <label>API Key</label>
            <div className="api-key-field">
              <Field
                type={showKey ? 'text' : 'password'}
                value={apiKey}
                onChange={(event) => setApiKey(event.target.value)}
                // 误粘的首尾空格/换行肉眼不可见，却是「Key 无效」最常见的原因（#4）：
                // 失焦时直接裁掉，用户看到的和保存的就是同一个值。
                onBlur={(event) => setApiKey(event.target.value.trim())}
                placeholder={
                  settings.apiKeyConfigured
                    ? `${t('已保存')} ${groupDigits(settings.apiKeyHint)}${t('，留空则不修改')}`
                    : t('粘贴 API Key')
                }
                spellCheck={false}
                autoComplete="off"
              />
              <Button
                type="button"
                className="icon-button api-key-toggle"
                aria-label={showKey ? t('隐藏 API Key') : t('显示 API Key')}
                title={showKey ? t('隐藏 API Key') : t('显示 API Key')}
                onClick={() => setShowKey((value) => !value)}
              >
                <Icon name={showKey ? 'eyeOff' : 'eye'} size={16} />
              </Button>
            </div>
            {preset?.keyUrl ? (
              <p className="field-hint key-link-row">
                <span>{t('获取地址')}</span>
                {/* 走的是既有外壳通道：`target="_blank"` 由主进程 `setWindowOpenHandler` 交给
                    `shell.openExternal`，不需要新增 IPC。内容不可选中时另给一个复制按钮兜底。 */}
                <a className="key-link" href={preset.keyUrl} target="_blank" rel="noreferrer">
                  {preset.keyUrl}
                </a>
                <Button
                  type="button"
                  className="text-button"
                  onClick={() => void copyKeyUrl(preset.keyUrl)}
                >
                  {keyUrlCopied ? t('已复制') : t('复制链接')}
                </Button>
              </p>
            ) : null}
            <p className={`field-hint${settings.apiKeyStorage === 'plain' ? ' is-warning' : ''}`}>
              {settings.apiKeyStorage === 'plain'
                ? t('系统钥匙串当前不可用，这个 Key 以明文保存在本机 settings.json（权限 0600）。修复钥匙串后重新填写一次即可恢复加密。')
                : t('保存在本机，使用系统钥匙串加密。')}
            </p>
          </div>
          <div className="form-row settings-advanced">
            <label>{t('任务模型覆盖')}</label>
            <div className="task-model-grid">
              <ModelField value={notesModel} onChange={setNotesModel} placeholder={t('读薄模型（留空用默认）')} suggestions={modelOptions} />
              <ModelField value={composeModel} onChange={setComposeModel} placeholder={t('成稿模型（留空用默认）')} suggestions={modelOptions} />
              <ModelField value={labModel} onChange={setLabModel} placeholder={t('工作台模型（留空用默认）')} suggestions={modelOptions} />
            </div>
            <p className="field-hint">{t('只覆盖模型 ID，Base URL 和 Key 继续使用上面的服务商。')}</p>
          </div>
          {priceModels.length > 0 ? (
            <div className="form-row settings-advanced">
              <label>{t('模型价格（只用于本地估算）')}</label>
              <div className="price-grid">
                {priceModels.map((id) => (
                  <div className="price-row" key={id}>
                    <span className="price-model">{id}</span>
                    <Field
                      value={aiPricing[id]?.input ?? ''}
                      onChange={(event) => {
                        const value = event.target.value
                        setAiPricing((current) => ({
                          ...current,
                          [id]: { input: value, output: current[id]?.output ?? '' },
                        }))
                      }}
                      inputMode="decimal"
                      placeholder={t('输入 ¥/百万 token')}
                      aria-label={`${id} ${t('输入价格')}`}
                    />
                    <Field
                      value={aiPricing[id]?.output ?? ''}
                      onChange={(event) => {
                        const value = event.target.value
                        setAiPricing((current) => ({
                          ...current,
                          [id]: { input: current[id]?.input ?? '', output: value },
                        }))
                      }}
                      inputMode="decimal"
                      placeholder={t('输出 ¥/百万 token')}
                      aria-label={`${id} ${t('输出价格')}`}
                    />
                  </div>
                ))}
              </div>
              <p className="field-hint">
                {t('已内置参考价（更新于')} {AI_PRICING_REFERENCE_DATE}
                {t('，美元按 1 USD ≈ 6.73 CNY 折算）；可直接改，最终以厂商账单为准。')}
              </p>
            </div>
          ) : null}
          <div className="form-row settings-advanced">
            <label>{t('月度 AI 预算')}</label>
            <div className="task-model-grid">
              <Checkbox className="checkbox-label" checked={aiBudgetEnabled} onChange={(next) => setAiBudgetEnabled(next)} label={t('超出后停止调用模型')} />
              <Field
                className="short-number"
                value={aiBudgetMonthly}
                onChange={(event) => setAiBudgetMonthly(event.target.value)}
                inputMode="decimal"
                placeholder={t('每月上限（元）')}
                aria-label={t('每月 AI 预算上限')}
                disabled={!aiBudgetEnabled}
              />
            </div>
            <p className="field-hint">
              {t('按上面的模型价格估算；到上限后新的生成会被拒绝，已经生成的内容和本地功能不受影响。')}
            </p>
          </div>
        </>
      ) : (
        <div className="demo-note">
          <strong>{t('演示模式')}</strong>
          <p>
            {t('不需要 API Key，会生成固定的示例笔记来展示完整流程。正式使用时选择上面任意一个真实模型服务，填入 Key 后即可按章生成带原文引用的笔记。')}
          </p>
        </div>
      )}
    </>
  )
}
