import { Button } from './Controls.js'
import { CloseIcon } from './Icon.js'
import { useEffect, useRef, useState, type JSX } from 'react'

import { t, useLocale } from '../lib/i18n.js'
import { messageOf } from '../lib/errors.js'
import { useDialogFocus } from '../lib/useDialogFocus.js'

interface OnboardingDialogProps {
  hasSample: boolean
  demo: boolean
  onImportSample(): Promise<string | null>
  onOpenSample(bookId?: string): void
  onOpenImport(): void
  onOpenSettings(): void
  /** × 与「跳过」：用户明确放弃引导，调用方会写入 onboarding-done 标记。 */
  onClose(): void
  /**
   * Esc 的「暂时收起」：不写 done 标记，下次启动仍会出现。
   * 键盘用户需要一个不落盘的退出方式（`useDialogFocus` 的 Esc 语义 + WAI-ARIA 弹窗惯例），
   * 但一次误按 Esc 不该和「放弃引导」等价（新手体验 #1）。缺省退回 `onClose`。
   */
  onDismiss?(): void
}

const EXAMPLE_ORIGINAL =
  '专注不是把注意力锁死在一个点上，而是不断把走神的自己带回来。许多人以为自己缺乏意志力，其实缺的是回到任务上的动作。'

const EXAMPLE_DRAFT = [
  '专注不是一种持续紧绷的状态，而是一连串「发现走神—把注意力带回来」的动作。',
  '真正稀缺的不是意志力，而是觉察的速度：越早发现自己飘走，复位消耗的注意力越少。',
].join('')

/** 渲染新手引导对话框组件。 */
export function OnboardingDialog({
  hasSample,
  demo,
  onImportSample,
  onOpenSample,
  onOpenImport,
  onOpenSettings,
  onClose,
  onDismiss,
}: OnboardingDialogProps): JSX.Element {
  useLocale()
  const dismiss = onDismiss ?? onClose
  // Esc 走「暂时收起」而不是 onClose：它不写 done 标记，误按后下次启动还能再见到引导。
  const dialogRef = useDialogFocus<HTMLDivElement>(true, dismiss, 'button')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // 导入是异步的：resolve 时引导可能已经被关掉（× / 跳过）。之后既不能再写 state，
  // 也不能把用户刚触发的导航覆盖成「打开示例书」（#113）。StrictMode 下 effect 会挂载两次，
  // 所以 body 里要重新置 true。
  const aliveRef = useRef(true)
  const busyRef = useRef(false)
  useEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
    }
  }, [])

  /** 导入示例。 */
  async function importSample(): Promise<void> {
    // setBusy 要等下一帧才生效，同帧连点会发两次导入。
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    setError(null)
    try {
      const bookId = await onImportSample()
      if (!aliveRef.current) return
      if (bookId) onOpenSample(bookId)
    } catch (err) {
      // 界面只给本地化整句：导入要经过 IPC → SQLite，原始报错里常带库文件的绝对路径与
      // `SQLITE_*` 错误码，既没有译文也泄漏本地目录结构（见 #52）。
      console.error('[onboarding] 导入示例书失败', messageOf(err))
      if (aliveRef.current) setError(t('示例书导入失败，请重试。'))
    } finally {
      busyRef.current = false
      if (aliveRef.current) setBusy(false)
    }
  }

  return (
    /*
     * 遮罩刻意不响应点击关闭（新手体验 #1）：
     * 其它弹窗用 `useOverlayClose` 收敛「只认左键、按下与松开都在遮罩自身」，但引导是**一次性**的
     * —— 任何一次关闭都会让 App 写入 `reading-notes-onboarding-done`，误触遮罩后引导再也不出现。
     * 所以这里显式排除在 useOverlayClose 之外，遮罩点击不关闭；真正会写入 done 标记的只有 × 与
     * 「跳过，先自己看看」两个**可见**按钮。Esc 仍可关（弹窗惯例，键盘用户需要一个出口），但走的
     * 是 `onDismiss`——只收起本次、不落标记，下次启动还会出现。已写过 done 标记的老用户不受影响。
     */
    <div className="modal-backdrop onboarding-backdrop">
      <div
        ref={dialogRef}
        className="onboarding-card"
        role="dialog"
        aria-modal="true"
        aria-label={t('首次使用引导')}
      >
        <div className="onboarding-head">
          <div>
            <h2>{t('先看看它能把一章变成什么。')}</h2>
            <p>{t('不用先配 Key。用一本两章的示例书走一遍，看到改写结果后再决定要不要用自己的书。')}</p>
            <p className="onboarding-privacy">
              {t('书和笔记保存在本机；使用真实模型时，相关正文和图片会发送给你选择的模型服务商。')}
            </p>
          </div>
          <Button type="button" className="icon-button" onClick={onClose} aria-label={t('关闭')}>
            <CloseIcon />
          </Button>
        </div>

        <div className="onboarding-example" aria-label={t('改写效果示例')}>
          <div>
            <span className="onboarding-example-label">{t('原文')}</span>
            <p>{t(EXAMPLE_ORIGINAL)}</p>
          </div>
          <div className="is-draft">
            <span className="onboarding-example-label">{t('改写后')}</span>
            <p>{t(EXAMPLE_DRAFT)}</p>
          </div>
        </div>

        <ol className="onboarding-steps">
          <li className={hasSample ? 'is-done' : 'is-active'}>
            <span className="onboarding-no">01</span>
            <div>
              <h3>{t('打开示例书')}</h3>
              <p>{t('两章、带小标题和例子，足够看出「读薄」和「卡片」到底长什么样。')}</p>
              <div className="onboarding-actions">
                {hasSample ? (
                  <Button
                    type="button"
                    className="primary-button small"
                    onClick={() => onOpenSample()}
                    disabled={busy}
                  >
                    {t('打开示例书')}
                  </Button>
                ) : (
                  <Button type="button" className="primary-button small" onClick={() => void importSample()} disabled={busy}>
                    {busy ? t('正在导入…') : t('导入并打开示例书')}
                  </Button>
                )}
                <Button type="button" className="text-button" onClick={onOpenImport} disabled={busy}>
                  {t('导入我自己的书')}
                </Button>
              </div>
            </div>
          </li>

          <li className={hasSample ? 'is-active' : ''}>
            <span className="onboarding-no">02</span>
            <div>
              <h3>{t('点一次「读薄这一章」')}</h3>
              <p>
                {t('打开示例书后，点右侧「读薄这一章」——AI 会把这一章浓缩成可编辑的读薄稿，再提炼成卡片。演示模式会给出固定样例，但流程和真实生成一致。')}
              </p>
              <p className="field-hint" style={{ margin: 0 }}>
                {t('如果这一章已经有示例结果，可以直接看草稿和卡片，或点「重新读薄」再看一次生成过程。')}
              </p>
              <div className="onboarding-actions">
                <Button type="button" className="ghost-button small" onClick={() => onOpenSample()} disabled={!hasSample || busy}>
                  {t('打开示例书')}
                </Button>
                {/*
                  按钮禁用时必须说明原因（新手体验 #5）：旧版只有一颗灰按钮，用户不知道是
                  没打开示例书、还是导入没成功。禁用的同时给一句显式的前置条件说明。
                */}
                {!hasSample ? (
                  <span className="field-hint" style={{ margin: 0 }}>{t('先完成上一步：打开示例书')}</span>
                ) : null}
              </div>
            </div>
          </li>

          <li>
            <span className="onboarding-no">03</span>
            <div>
              <h3>{t('配置真实模型（可选）')}</h3>
              <p>
                {demo
                  ? t('想用自己的书时再配置。选服务商、粘贴 API Key，点「测试连接」确认可用后记得保存。')
                  : t('当前已经配置了真实模型。建议先跑一章快速档，确认质量和费用，再跑整本。')}
              </p>
              <div className="onboarding-actions">
                <Button type="button" className="ghost-button small" onClick={onOpenSettings} disabled={busy}>
                  {t('打开模型设置')}
                </Button>
                {demo ? (
                  <span className="field-hint" style={{ margin: 0 }}>{t('「测试连接」只验证，不会自动保存。')}</span>
                ) : null}
              </div>
            </div>
          </li>
        </ol>

        {error ? <div className="inline-error" role="alert">{error}</div> : null}

        <div className="onboarding-foot">
          <span>
            {t('读薄 = 把一章改写成可发布文章；卡片 = 核心观点；成书 = 把整本读薄稿合成一篇长文。完整说明在顶栏「?」或设置 →「使用手册」里。')}
          </span>
          <Button type="button" className="text-button" onClick={onClose}>
            {t('跳过，先自己看看')}
          </Button>
        </div>
      </div>
    </div>
  )
}
