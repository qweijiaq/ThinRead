import { Button, Field } from './Controls.js'
import { useState, type JSX } from 'react'

import type { SettingsView, TestResult } from '../../shared/types.js'
import { bridge } from '../lib/bridge.js'
import { t } from '../lib/i18n.js'
import { confirmDialog } from './ConfirmDialog.js'

interface SettingsLockSectionProps {
  settings: SettingsView
  onSaved(settings: SettingsView, options?: { silent?: boolean }): void
}

/** 渲染设置锁区块组件。 */
export function SettingsLockSection({ settings, onSaved }: SettingsLockSectionProps): JSX.Element {
  const [lockPasscode, setLockPasscode] = useState('')
  const [lockTest, setLockTest] = useState<TestResult | null>(null)

  /** 保存应用锁。 */
  async function saveAppLock(): Promise<void> {
    const passcode = lockPasscode.trim()
    if (passcode.length < 4) {
      setLockTest({ ok: false, message: t('应用锁密码至少 4 个字符。') })
      return
    }
    try {
      await bridge.setAppLock(passcode)
      setLockPasscode('')
      setLockTest({ ok: true, message: t('应用锁已开启；下次启动需要输入密码。') })
      onSaved(await bridge.getSettings())
    } catch (error) {
      setLockTest({ ok: false, message: error instanceof Error ? error.message : String(error) })
    }
  }

  /** 禁用应用锁。 */
  async function disableAppLock(): Promise<void> {
    const confirmed = await confirmDialog({
      title: t('关闭应用锁'),
      message: t('关闭后下次启动不再需要密码。继续？'),
      confirmLabel: t('关闭应用锁'),
      danger: true,
    })
    if (!confirmed) return
    try {
      await bridge.setAppLock(null)
      setLockPasscode('')
      setLockTest({ ok: true, message: t('应用锁已关闭。') })
      onSaved(await bridge.getSettings())
    } catch (error) {
      setLockTest({ ok: false, message: error instanceof Error ? error.message : String(error) })
    }
  }

  return (
    <div className="form-row settings-advanced">
      <label>{t('应用锁')}</label>
      <Field
        type="password"
        value={lockPasscode}
        onChange={(event) => setLockPasscode(event.target.value)}
        placeholder={settings.appLockEnabled ? t('输入新密码可修改应用锁') : t('设置 4 位以上密码')}
        autoComplete="new-password"
        spellCheck={false}
      />
      <div className="backup-actions">
        <Button type="button" className="ghost-button small" onClick={() => void saveAppLock()}>
          {settings.appLockEnabled ? t('修改应用锁') : t('开启应用锁')}
        </Button>
        {settings.appLockEnabled ? (
          <Button type="button" className="ghost-button small" onClick={() => void disableAppLock()}>
            {t('关闭应用锁')}
          </Button>
        ) : null}
      </div>
      <p className="field-hint">
        {t('下次启动需要输入密码。密码哈希保存在本机；忘记后只能手动删除 settings.json 里的 lock 字段。')}
      </p>
      {lockTest ? (
        <div className={`test-result ${lockTest.ok ? 'ok' : 'fail'}`}>{lockTest.message}</div>
      ) : null}
    </div>
  )
}
