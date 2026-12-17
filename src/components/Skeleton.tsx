import type { JSX } from 'react'

import { t } from '../lib/i18n.js'

/** Keep quick local reads quiet. The status never imitates an unknown page layout. */
export function LoadingStatus({ label = t('正在加载…') }: { label?: string }): JSX.Element {
  return <div className="loading-status" role="status">{label}</div>
}

/** 渲染页面加载中组件。 */
export function PageLoading(): JSX.Element {
  return <main className="page-loading" aria-busy="true"><LoadingStatus /></main>
}
