import { Button, Field } from './Controls.js'
import { useState, type JSX } from 'react'

import { BUILTIN_EXTENSIONS } from '../../shared/extensions.js'
import type { GenerationMode, NotesLanguage, ReaderStyle, SettingsView, VisionMode } from '../../shared/types.js'
import { setLocale, t, useLocale } from '../lib/i18n.js'
import { getAutoNext, getDailyGoal, setAutoNext, setDailyGoal } from '../lib/preferences.js'
import { Checkbox } from './Checkbox.js'
import { Select } from './Select.js'

// 只存中文原文，不在模块级调 `t()`：`t()` 读的是 i18n.ts 的模块级 `locale`，模块 import 时
// 求值一次就把译文固化，本对话框里再切语言（`useLocale()` 只是重渲染）拿不回原文，
// 「打开时为英文、之后切回中文」会让这几组按钮一直停在英文（#148）。
const THEME_OPTIONS: Array<[ReaderStyle['theme'], string]> = [
  ['folio', '松石'],
  ['paper', '纸色'],
  ['plain', '纯白'],
  ['warm', '暖色'],
  ['night', '夜间'],
]

const MODE_OPTIONS: Array<[GenerationMode, string]> = [
  ['fast', '快速'],
  ['standard', '标准'],
  ['deep', '精读'],
]

const MODE_HINTS: Record<GenerationMode, string> = {
  fast: '跳过断言回查和卡片延伸，最快、最省 token；适合先看结构。',
  standard: '读薄、回查、卡片延伸都保留，速度和质量的默认平衡。',
  deep: '额外做一轮全局回查，并保留全部延伸；适合重要章节。',
}

interface SettingsGeneralSectionProps {
  settings: SettingsView
  showAdvanced: boolean
  onToggleAdvanced(): void
  coreMode: boolean
  onToggleCoreMode(value: boolean): void
  theme: ReaderStyle['theme']
  onThemeChange(theme: ReaderStyle['theme']): void
  generationMode: GenerationMode
  onGenerationModeChange(mode: GenerationMode): void
  notesLanguage: NotesLanguage
  onNotesLanguageChange(language: NotesLanguage): void
  visionMode: VisionMode
  onVisionModeChange(mode: VisionMode): void
  onOpenManual(): void
}

/** 渲染设置通用区块组件。 */
export function SettingsGeneralSection({
  settings,
  showAdvanced,
  onToggleAdvanced,
  coreMode,
  onToggleCoreMode,
  theme,
  onThemeChange,
  generationMode,
  onGenerationModeChange,
  notesLanguage,
  onNotesLanguageChange,
  visionMode,
  onVisionModeChange,
  onOpenManual,
}: SettingsGeneralSectionProps): JSX.Element {
  const locale = useLocale()
  const [dailyGoal, setDailyGoalState] = useState(getDailyGoal)
  const [autoNext, setAutoNextState] = useState(getAutoNext)

  return (
    <>
      <div className="settings-quick-jump">
        <Button
          type="button"
          className="text-button"
          onClick={() =>
            document.getElementById('settings-models')?.scrollIntoView({ block: 'start', behavior: 'smooth' })
          }
        >
          {t('跳到模型服务')}
        </Button>
      </div>
      <div className="form-row">
        <label>{t('界面模式')}</label>
        <Checkbox
          checked={coreMode}
          onChange={onToggleCoreMode}
          label={t('精简模式：只显示阅读、读薄、卡片和成书')}
        />
        <p className="field-hint">
          {t('关闭后会显示 AI 内容库、知识地图、AI 工具和工作台等完整入口。')}
        </p>
      </div>

      {settings.keysNeedReentry ? (
        <div className="inline-notice" role="status">
          {t('这个备份来自另一台机器，部分 API Key 无法在当前系统解密；需要重新填写后才能继续使用。')}
        </div>
      ) : null}
      <div className="form-row settings-mode-toggle">
        <div>
          <strong>{t('显示高级设置')}</strong>
          <p className="field-hint">{t('TTS、Readwise、价格、备份和应用锁默认收起。')}</p>
        </div>
        <Button type="button" className="ghost-button small" onClick={onToggleAdvanced}>
          {showAdvanced ? t('收起高级设置') : t('显示高级设置')}
        </Button>
      </div>

      <div className="form-row">
        <label>{t('界面语言（Beta）')}</label>
        <div className="segmented theme-segmented">
          <Button type="button" className={locale === 'zh' ? 'active' : ''} onClick={() => setLocale('zh')}>
            {t('中文')}
          </Button>
          <Button type="button" className={locale === 'en' ? 'active' : ''} onClick={() => setLocale('en')}>
            English
          </Button>
        </div>
        <p className="field-hint">{t('主要界面已支持英文，剩余界面仍在迁移。')}</p>
      </div>

      <div className="form-row settings-advanced">
        <label>{t('扩展能力')}</label>
        <p className="field-hint">
          {t('内置浏览器收录扩展只申请 browser:capture；扩展清单、权限边界和校验方式见使用手册。')}
        </p>
        <div className="extension-list">
          {BUILTIN_EXTENSIONS.map((extension) => (
            <div className="extension-row" key={extension.id}>
              <div>
                <strong>{t(extension.name)}</strong>
                <p>{t(extension.description)}</p>
              </div>
              <span className="extension-caps">
                {extension.capabilities.map((capability) => t(capability)).join(' · ')}
              </span>
            </div>
          ))}
        </div>
        <Button type="button" className="text-button" onClick={onOpenManual}>
          {t('查看扩展说明')}
        </Button>
      </div>

      <div className="form-row">
        <label>{t('主题')}</label>
        <div className="segmented theme-segmented">
          {THEME_OPTIONS.map(([value, label]) => (
            <Button
              key={value}
              type="button"
              className={theme === value ? 'active' : ''}
              onClick={() => onThemeChange(value)}
            >
              {t(label)}
            </Button>
          ))}
        </div>
        <p className="field-hint">{t('主题应用到整个应用：顶栏、侧栏、书架、笔记和正文。')}</p>
      </div>

      <div className="form-row">
        <label>{t('生成档位')}</label>
        <div className="segmented theme-segmented">
          {MODE_OPTIONS.map(([value, label]) => (
            <Button
              key={value}
              type="button"
              className={generationMode === value ? 'active' : ''}
              onClick={() => onGenerationModeChange(value)}
            >
              {t(label)}
            </Button>
          ))}
        </div>
        <p className="field-hint">{t(MODE_HINTS[generationMode])}</p>
      </div>

      <div className="form-row">
        <label>{t('外文书籍读薄语言')}</label>
        <Select
          value={notesLanguage}
          onChange={(value) => onNotesLanguageChange(value as NotesLanguage)}
          ariaLabel={t('外文书籍读薄语言')}
          options={[
            { value: 'zh', label: t('简体中文（默认）') },
            { value: 'source', label: t('跟随原文') },
          ]}
        />
        <p className="field-hint">
          {t('外文书籍默认把读薄稿和知识点翻成中文；选「跟随原文」则保持原语言。引用证据始终保留原文。')}
        </p>
      </div>

      <div className="form-row">
        <label>{t('图片理解')}</label>
        <Select
          value={visionMode}
          onChange={(value) => onVisionModeChange(value as VisionMode)}
          ariaLabel={t('图片理解')}
          options={[
            { value: 'auto', label: t('自动（仅视觉模型）') },
            { value: 'always', label: t('总是发送图片') },
            { value: 'off', label: t('关闭视觉') },
          ]}
        />
        <p className="field-hint">
          {t('读薄和卡片会把章节里的图表、流程图发送给你配置的模型服务商；自动模式只对已知支持视觉的模型发送。图注和 alt 始终作为文字参考。')}
        </p>
      </div>

      <div className="form-row">
        <label>{t('每日阅读目标')}</label>
        <div className="goal-input">
          <Field
            type="number"
            min={0}
            max={240}
            step={5}
            value={dailyGoal || ''}
            placeholder={t('0 表示不设目标')}
            onChange={(event) => {
              const next = Math.max(0, Math.min(240, Number(event.target.value) || 0))
              setDailyGoalState(next)
              setDailyGoal(next)
            }}
          />
          <span>{t('分钟')}</span>
        </div>
        <p className="field-hint">{t('目标会显示在书架顶部，只在本机保存。')}</p>
      </div>

      <div className="form-row">
        <label>{t('自动续读')}</label>
        <Checkbox
          checked={autoNext}
          onChange={(checked) => {
            setAutoNextState(checked)
            setAutoNext(checked)
          }}
          label={t('读到底自动进入下一章')}
        />
        <p className="field-hint">{t('滚到章尾会出现 3 秒倒计时，可随时取消。')}</p>
      </div>

      <div className="settings-divider" />
    </>
  )
}
