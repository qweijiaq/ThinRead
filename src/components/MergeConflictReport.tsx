import { useState, type JSX } from 'react'

import type { MergeSnapshotResult, SyncMergePolicy } from '../../shared/types.js'
import { t, useLocale } from '../lib/i18n.js'
import { Select } from './Select.js'
import { fullDateTime } from './locale-date.js'

const POLICIES: SyncMergePolicy[] = ['newest', 'local', 'remote']

/** 合并策略标签。 */
export function mergePolicyLabel(policy: SyncMergePolicy): string {
  if (policy === 'local') return t('保留本地版本')
  if (policy === 'remote') return t('采用快照版本')
  return t('保留较新版本')
}

interface MergePolicySelectProps {
  value: SyncMergePolicy
  onChange(policy: SyncMergePolicy): void
  disabled?: boolean
}

/** 合并快照时冲突记录的取舍策略；默认取较新一方，与旧行为一致。 */
export function MergePolicySelect({ value, onChange, disabled = false }: MergePolicySelectProps): JSX.Element {
  useLocale()
  return (
    <div className="merge-policy-row">
      <span className="field-hint">{t('冲突处理')}</span>
      <Select
        value={value}
        options={POLICIES.map((policy) => ({ value: policy, label: mergePolicyLabel(policy) }))}
        onChange={(next) => {
          if (next === 'newest' || next === 'local' || next === 'remote') onChange(next)
        }}
        disabled={disabled}
        ariaLabel={t('同步冲突处理方式')}
      />
    </div>
  )
}

interface MergeConflictReportProps {
  result: MergeSnapshotResult | null
}

/** 合并完成后列出发生冲突的笔记/标注及最终采用的一方。 */
export function MergeConflictReport({ result }: MergeConflictReportProps): JSX.Element | null {
  useLocale()
  const [expanded, setExpanded] = useState(false)
  if (!result || result.conflictCount === 0) return null
  const hidden = result.conflictCount - result.conflicts.length
  const shown = expanded ? result.conflicts : result.conflicts.slice(0, 5)
  return (
    <div className="merge-conflicts" role="status" aria-live="polite">
      <strong>{`${t('合并冲突')} ${result.conflictCount} ${t('条')}`}</strong>
      <ul>
        {shown.map((conflict) => (
          <li key={`${conflict.entity}-${conflict.id}`}>
            <span className="merge-conflict-title">
              {conflict.entity === 'note' ? t('笔记') : t('标注')} · {conflict.title}
            </span>
            <span className="merge-conflict-meta">
              {t('本地')} {fullDateTime(conflict.localUpdatedAt)} · {t('快照')} {fullDateTime(conflict.remoteUpdatedAt)} ·{' '}
              {conflict.resolution === 'local' ? t('保留本地') : t('采用快照')}
            </span>
          </li>
        ))}
      </ul>
      {result.conflicts.length > 5 ? (
        <button type="button" className="text-button" onClick={() => setExpanded((next) => !next)}>
          {expanded
            ? t('收起')
            : hidden > 0
              ? `${t('展开全部')} (${result.conflicts.length})`
              : t('展开全部')}
        </button>
      ) : null}
    </div>
  )
}
