import { Button, Field } from './Controls.js'
import { useState, type Dispatch, type JSX, type SetStateAction } from 'react'

import type { SettingsView, TestResult } from '../../shared/types.js'
import { bridge } from '../lib/bridge.js'
import { t } from '../lib/i18n.js'
import { CloseIcon } from './Icon.js'

interface SettingsIntegrationsSectionProps {
  settings: SettingsView
  readwiseToken: string
  setReadwiseToken: Dispatch<SetStateAction<string>>
  qwenTtsBaseUrl: string
  setQwenTtsBaseUrl: Dispatch<SetStateAction<string>>
  qwenTtsModel: string
  setQwenTtsModel: Dispatch<SetStateAction<string>>
  qwenTtsVoiceA: string
  setQwenTtsVoiceA: Dispatch<SetStateAction<string>>
  qwenTtsVoiceB: string
  setQwenTtsVoiceB: Dispatch<SetStateAction<string>>
  qwenTtsVoiceEn: string
  setQwenTtsVoiceEn: Dispatch<SetStateAction<string>>
  qwenTtsPricePerK: string
  setQwenTtsPricePerK: Dispatch<SetStateAction<string>>
  qwenTtsVoices: string[]
  setQwenTtsVoices: Dispatch<SetStateAction<string[]>>
  qwenTtsKey: string
  setQwenTtsKey: Dispatch<SetStateAction<string>>
}

/** 渲染设置集成区块组件。 */
export function SettingsIntegrationsSection({
  settings,
  readwiseToken,
  setReadwiseToken,
  qwenTtsBaseUrl,
  setQwenTtsBaseUrl,
  qwenTtsModel,
  setQwenTtsModel,
  qwenTtsVoiceA,
  setQwenTtsVoiceA,
  qwenTtsVoiceB,
  setQwenTtsVoiceB,
  qwenTtsVoiceEn,
  setQwenTtsVoiceEn,
  qwenTtsPricePerK,
  setQwenTtsPricePerK,
  qwenTtsVoices,
  setQwenTtsVoices,
  qwenTtsKey,
  setQwenTtsKey,
}: SettingsIntegrationsSectionProps): JSX.Element {
  const [readwiseTest, setReadwiseTest] = useState<TestResult | null>(null)
  const [newVoice, setNewVoice] = useState('')

  /** 测试 Readwise 令牌并展示结果。 */
  async function testReadwiseToken(): Promise<void> {
    setReadwiseTest(null)
    try {
      setReadwiseTest(await bridge.testReadwise(readwiseToken.trim() || undefined))
    } catch (error) {
      setReadwiseTest({ ok: false, message: error instanceof Error ? error.message : String(error) })
    }
  }

  /** 添加语音。 */
  function addVoice(): void {
    const value = newVoice.trim()
    if (!value) return
    setQwenTtsVoices((current) => [...new Set([...current, value])])
    setNewVoice('')
  }

  /** 移除语音。 */
  function removeVoice(voice: string): void {
    setQwenTtsVoices((current) => current.filter((item) => item !== voice))
  }

  return (
    <>
      <div className="form-row settings-advanced">
        <label>Readwise API Token</label>
        <Field
          type="password"
          value={readwiseToken}
          onChange={(event) => setReadwiseToken(event.target.value)}
          placeholder={settings.readwiseConfigured ? t('已保存，留空则不修改') : t('可选，用于同步 Readwise 划线')}
          spellCheck={false}
        />
        <p className="field-hint">{t('在 readwise.io/access_token 获取；Token 用系统钥匙串加密保存在本机。')}</p>
        <div className="backup-actions">
          <Button type="button" className="ghost-button small" onClick={() => void testReadwiseToken()}>
            {t('测试 Readwise')}
          </Button>
        </div>
        {readwiseTest ? (
          <div className={`test-result ${readwiseTest.ok ? 'ok' : 'fail'}`}>{readwiseTest.message}</div>
        ) : null}
      </div>

      <div className="form-row settings-advanced">
        <label>{t('千问 TTS（阿里云百炼）')}</label>
        <Field
          value={qwenTtsBaseUrl}
          onChange={(event) => setQwenTtsBaseUrl(event.target.value)}
          placeholder="https://dashscope.aliyuncs.com/api/v1"
          spellCheck={false}
        />
        <div className="form-row-inline">
          <Field
            value={qwenTtsModel}
            onChange={(event) => setQwenTtsModel(event.target.value)}
            placeholder="qwen-audio-3.1-tts-flash"
            spellCheck={false}
          />
          <Field
            value={qwenTtsVoiceA}
            onChange={(event) => setQwenTtsVoiceA(event.target.value)}
            placeholder={t('A 音色，如 longanhuan_v3.1')}
            spellCheck={false}
          />
          <Field
            value={qwenTtsVoiceB}
            onChange={(event) => setQwenTtsVoiceB(event.target.value)}
            placeholder={t('B 音色，可留空复用 A')}
            spellCheck={false}
          />
        </div>
        <Field
          value={qwenTtsVoiceEn}
          onChange={(event) => setQwenTtsVoiceEn(event.target.value)}
          placeholder={t('英文音色（可选，留空复用 A）')}
          spellCheck={false}
        />
        <Field
          type="number"
          min={0}
          step={0.001}
          className="short-number"
          value={qwenTtsPricePerK}
          onChange={(event) => setQwenTtsPricePerK(event.target.value)}
          placeholder={t('价格（元/千字符，可选）')}
          spellCheck={false}
        />
        <div className="voice-library">
          {qwenTtsVoices.map((voice) => (
            <span key={voice} className="voice-chip">
              <code>{voice}</code>
              <Button type="button" onClick={() => setQwenTtsVoiceA(voice)}>{t('设为 A')}</Button>
              <Button type="button" onClick={() => setQwenTtsVoiceB(voice)}>{t('设为 B')}</Button>
              <Button type="button" onClick={() => setQwenTtsVoiceEn(voice)}>{t('设为英文')}</Button>
              <Button
                type="button"
                className="voice-chip-remove"
                onClick={() => removeVoice(voice)}
                aria-label={`${t('删除音色')} ${voice}`}
              >
                <CloseIcon />
              </Button>
            </span>
          ))}
        </div>
        <div className="backup-actions">
          <Field
            value={newVoice}
            onChange={(event) => setNewVoice(event.target.value)}
            placeholder={t('输入音色 ID，例如 longanhuan_v3.1')}
            spellCheck={false}
          />
          <Button type="button" className="ghost-button small" onClick={addVoice}>
            {t('加入音色库')}
          </Button>
        </div>
        <p className="field-hint">{t('音色库只保存 ID，不会自动验证；建议先在百炼控制台确认音色可用。')}</p>
        <Field
          type="password"
          value={qwenTtsKey}
          onChange={(event) => setQwenTtsKey(event.target.value)}
          placeholder={settings.qwenTtsConfigured ? t('已保存，留空则不修改') : t('可选，留空复用阿里云百炼主 Key')}
          spellCheck={false}
        />
        <p className="field-hint">
          {t('与 english-penpal 同款：千问语音合成，模型 qwen-audio-3.1-tts-flash，走阿里云百炼原生 SpeechSynthesizer 接口。Key 留空时复用「阿里云百炼」主模型的 Key；专属业务空间请把 Base URL 换成自己的域名。文本会发送到该服务，按字符计费。')}
        </p>
        <p className="field-hint">{t('英文段落会自动使用英文音色；留空时复用 A 音色。')}</p>
        <p className="field-hint">{t('填写价格后，整章导出会按字符数估算费用；不填只显示字符数。')}</p>
      </div>

      <div className="settings-divider" />
    </>
  )
}
