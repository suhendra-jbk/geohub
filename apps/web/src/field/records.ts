// How a record is named in lists.
import { getLocale } from '../i18n'
import type { FieldField } from './db'

/** Choices are stored as codes; people know their labels. */
export function withLabels(values: Record<string, unknown>, schema: FieldField[] = []) {
  const out = { ...values }
  for (const f of schema)
    if (f.domain?.type === 'coded' && out[f.name] != null)
      out[f.name] = f.domain.values.find((v) => v.code === out[f.name])?.label || out[f.name]
  return out
}

/** An answer with a time is stored as text, such as `2026-12-28T08:30+07:00`. */
const readable = (v: unknown) =>
  typeof v === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(v) && !isNaN(Date.parse(v))
    ? new Date(v).toLocaleString(getLocale(), { dateStyle: 'medium', timeStyle: 'short' })
    : String(v)

/** The filled-in attributes in the order of the schema, without system fields and relation keys. */
export function filledIn(props: Record<string, unknown>, schema: FieldField[] = []): string[] {
  const labels = withLabels(props, schema)
  return schema
    .filter((f) => !f.relation && !f.name.startsWith('_') && (labels[f.name] ?? '') !== '')
    .map((f) => readable(labels[f.name]))
}
export const shortId = (id: string) => `#${id.slice(0, 8)}`
