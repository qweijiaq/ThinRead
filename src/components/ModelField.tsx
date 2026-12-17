import type { JSX } from 'react'
import { t, useLocale } from '../lib/i18n.js'
import { Field } from './Controls.js'
import { Select } from './Select.js'

interface ModelFieldProps {
  id?: string
  value: string
  suggestions: string[]
  placeholder: string
  onChange(value: string): void
}

/** 渲染模型字段组件。 */
export function ModelField({id, value, suggestions, placeholder, onChange}: ModelFieldProps): JSX.Element {
  useLocale()
  return <div className="model-field">
    <Field id={id} value={value} aria-label={id ? undefined : placeholder} placeholder={placeholder}
      autoComplete="off" spellCheck={false} onChange={e => onChange(e.target.value)} />
    <Select value={value} onChange={onChange} ariaLabel={t('选择模型') + ' · ' + placeholder}
      disabled={!suggestions.length} searchable options={suggestions.map(model => ({value:model,label:model}))} />
  </div>
}
