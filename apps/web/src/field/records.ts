// How a record is named in lists.
import { getLocale, tx } from '../i18n'
import type { FieldField } from './db'

/** Choices are stored as codes; people know their labels. */
export function withLabels(values: Record<string, unknown>, schema: FieldField[] = []) {
  const out = { ...values }
  for (const f of schema)
    if (f.domain?.type === 'coded' && out[f.name] != null)
      out[f.name] = f.domain.values.find((v) => v.code === out[f.name])?.label || out[f.name]
  return out
}

/** Dates are stored as text: `2026-12-28`, or with a time `2026-12-28T08:30+07:00`. */
const DATE = /^\d{4}-\d\d-\d\d(T\d\d:\d\d.*)?$/
function readable(v: unknown, f: FieldField): string {
  // Yes and no mean nothing without the question.
  if (typeof v === 'boolean')
    return `${f.alias || f.name}: ${v ? tx('Ya', 'Yes') : tx('Tidak', 'No')}`
  const time = typeof v === 'string' ? DATE.exec(v) : null
  if (!time || isNaN(Date.parse(String(v)))) return String(v)
  return new Date(String(v)).toLocaleString(
    getLocale(),
    // A date alone is read as midnight UTC, which is the day before in the Americas.
    time[1] ? { dateStyle: 'medium', timeStyle: 'short' } : { dateStyle: 'medium', timeZone: 'UTC' }
  )
}

/** The filled-in attributes in the order of the schema, without system fields and relation keys. */
export function filledIn(props: Record<string, unknown>, schema: FieldField[] = []): string[] {
  const labels = withLabels(props, schema)
  return schema
    .filter((f) => !f.relation && !f.name.startsWith('_') && (labels[f.name] ?? '') !== '')
    .map((f) => readable(labels[f.name], f))
}
export const shortId = (id: string) => `#${id.slice(0, 8)}`
