import { t } from '../lib/i18n.js'
import { bridge } from '../lib/bridge.js'
import { Component, type ErrorInfo, type ReactNode } from 'react'

import { reportRendererError } from '../lib/report-error.js'

interface ErrorBoundaryProps {
  children: ReactNode
  /** 出错时的上下文，例如 app、reader、lab。 */
  scope?: string
}

interface ErrorBoundaryState {
  error: Error | null
  componentStack: string | null
  copied: boolean
  copyFailed: boolean
  /** 「导出诊断包」的进行中 / 已保存位置 / 失败三态。 */
  exportBusy: boolean
  exportNotice: string | null
  exportFailed: boolean
}

/**
 * 兜住整棵子树的渲染错误。没有它时，任何一个组件抛错或 lazy chunk 加载失败
 * 都会让整页变白，用户只能杀进程。
 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = {
    error: null,
    componentStack: null,
    copied: false,
    copyFailed: false,
    exportBusy: false,
    exportNotice: null,
    exportFailed: false,
  }

  static getDerivedStateFromError(error: Error): Partial<ErrorBoundaryState> {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    this.setState({ componentStack: info.componentStack ?? null })
    reportRendererError(this.props.scope ?? 'app', error, { componentStack: info.componentStack })
  }

  private reload = (): void => {
    window.location.reload()
  }

  private copy = (): void => {
    const { error, componentStack } = this.state
    const text = [error?.name, error?.message, error?.stack, componentStack].filter(Boolean).join('\n\n')
    const done = (): void => this.setState({ copied: true, copyFailed: false })
    // 复制是本页唯一的诊断出口，静默失败等于诊断链断裂：失败要如实显示出来。
    const failed = (): void => this.setState({ copied: false, copyFailed: true })
    const fallback = (): void => {
      try {
        const api = bridge as { copyText?: (value: string) => Promise<void> } | undefined
        // `bridge` 是 Proxy：preload 没注入 window.api 时（启动即白屏的常见场景），
        // 光是读这个属性就会同步抛 TypeError。崩溃页已是最外层 UI，没人能接住它。
        const copyText = api?.copyText
        if (!copyText) {
          failed()
          return
        }
        void copyText.call(api, text).then(done).catch(failed)
      } catch {
        failed()
      }
    }
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(text).then(done).catch(fallback)
      return
    }
    fallback()
  }

  /**
   * 崩溃页上的「导出诊断包」（#210）。
   *
   * 原来这段文案指引用户去「设置 → 导出诊断包」，可一旦进入崩溃页，`props.children`
   * 整棵子树（含设置入口）都不再渲染；如果崩溃发生在启动阶段（lazy chunk 加载失败、根组件
   * 抛错），反复重载只会回到这一页，诊断路径成了死胡同。这里直接调 `bridge.exportDiagnostics()`。
   */
  private exportDiagnostics = (): void => {
    const fail = (): void =>
      this.setState({ exportBusy: false, exportFailed: true, exportNotice: t('导出诊断包失败，请重试。') })
    try {
      // 同 `copy()`：`bridge` 是 Proxy，preload 没注入 window.api 时读属性就会同步抛 TypeError。
      const api = bridge as
        | { exportDiagnostics?: () => Promise<{ saved: boolean; path: string | null }> }
        | undefined
      const run = api?.exportDiagnostics
      if (!run) {
        fail()
        return
      }
      this.setState({ exportBusy: true, exportFailed: false, exportNotice: null })
      void run
        .call(api)
        .then((result) => {
          this.setState({
            exportBusy: false,
            exportFailed: false,
            // 用户在选择框里取消时 `saved` 为 false，这不是错误，不提示成功也不提示失败。
            exportNotice: result.saved ? `${t('诊断包已导出到')} ${result.path ?? ''}`.trim() : null,
          })
        })
        .catch(fail)
    } catch {
      fail()
    }
  }

  render(): ReactNode {
    const { error, componentStack, copied, copyFailed, exportBusy, exportNotice, exportFailed } = this.state
    if (!error) return this.props.children

    return (
      <div className="crash-screen" role="alert">
        <div className="crash-card">
          <p className="crash-eyebrow">{t('页边 · ThinRead')}</p>
          <h1>{t('界面遇到了问题')}</h1>
          <p className="crash-lead">
            {t('这一步的界面没能渲染出来。书和笔记都还在本地，重新加载通常可以恢复；如果反复出现，先导出诊断包再反馈。')}
          </p>
          <div className="crash-actions">
            <button type="button" className="primary-button" onClick={this.reload}>
              {t('重新加载')}
            </button>
            <button type="button" className="ghost-button" onClick={this.copy}>
              {copied ? t('已复制') : copyFailed ? t('复制失败，请改用导出诊断包') : t('复制错误信息')}
            </button>
            <button type="button" className="ghost-button" onClick={this.exportDiagnostics} disabled={exportBusy}>
              {exportBusy ? t('正在导出…') : t('导出诊断包')}
            </button>
          </div>
          {exportNotice ? (
            <p className={exportFailed ? 'inline-error' : 'field-hint'} role={exportFailed ? 'alert' : 'status'}>
              {exportNotice}
            </p>
          ) : null}
          <details className="crash-details">
            <summary>{t('查看错误详情')}</summary>
            <pre>
              {[error.name, error.message, error.stack, componentStack].filter(Boolean).join('\n\n')}
            </pre>
          </details>
          <p className="field-hint">
            {t('重新加载后仍然打不开的话，点上面的「导出诊断包」，把生成的 zip 发给开发者，里面有本机日志。')}
          </p>
        </div>
      </div>
    )
  }
}
