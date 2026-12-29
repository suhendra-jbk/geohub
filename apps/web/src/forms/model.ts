// The questions of a form and how they are answered. Used by GeoHub Field and by the preview of
// the Form Builder; the API has the same rules for publishing (apps/api/src/forms.rs).
import type { FieldField } from '../field/db'
import { fromLocalInput, hasTime, localDate, toLocalInput } from '../lib/dateTime'
import type { FieldDomain } from '../services/api'
import { tx } from '../i18n'

export type Kind =
  | 'text'
  | 'longtext'
  | 'number'
  | 'choice'
  | 'yesno'
  | 'date'
  | 'photo'
  | 'signature'
  | 'location'
  | 'section'

export type Op = 'eq' | 'ne' | 'filled' | 'empty'
export interface Condition {
  question: string
  op: Op
  value?: string | number | boolean
}
export type ShowIf = { all: Condition[] } | { any: Condition[] }

export type CodeType = 'text' | 'integer' | 'decimal'

export interface Question {
  /** Never changes, also when the label or the order does. */
  id: string
  type: Kind
  label: string
  hint?: string
  required?: boolean
  /** The column of the dataset that gets the answer. */
  column?: string
  showIf?: ShowIf
  /** A date question that asks for the time too. */
  time?: boolean
  /** What a date question starts with when the form opens; goes before a fixed default value. */
  autofill?: 'now' | 'today'
  // Only in a draft: publishing moves these to the schema of the dataset. A missing domain leaves
  // the one of the dataset as it is, `null` takes it away.
  integer?: boolean
  /** The type of the codes of a new choice question; text when it is missing. */
  dataType?: CodeType
  domain?: FieldDomain | null
  defaultValue?: string | number | boolean | null
  geometry?: 'Point' | 'LineString' | 'Polygon'
}
export interface Definition {
  questions: Question[]
}

export const hasColumn = (k: Kind) => !['photo', 'signature', 'location', 'section'].includes(k)
export const isFile = (k: Kind) => k === 'photo' || k === 'signature'

/** A question with what the dataset knows about its column: ready to be drawn. */
export interface Item extends Question {
  /** Where the answer is in the values. */
  key: string
  /** The form made from a schema has a switch for yes and no. */
  toggle?: boolean
}

export interface Answers {
  /** By column. */
  values: Record<string, unknown>
  /** By question. */
  files: Record<string, File[]>
  /** How many files the feature has already, by question. `unknown`: not to be found out offline. */
  kept?: Record<string, number> | 'unknown'
}

/** The questions of a form over the schema of its dataset, if there is one already. */
export function itemsOf(d: Definition, schema: FieldField[] = []): Item[] {
  return d.questions.map((q) => {
    const field = hasColumn(q.type) ? schema.find((f) => f.name === q.column) : undefined
    return {
      ...q,
      key: (hasColumn(q.type) && q.column) || q.id,
      domain: q.domain === undefined ? field?.domain : q.domain,
      defaultValue: q.defaultValue === undefined ? field?.defaultValue : q.defaultValue,
      integer: field ? field.dataType === 'integer' : q.integer,
      ...(q.type === 'choice' && field && { dataType: field.dataType as CodeType })
    }
  })
}

/** The type of question that fits a column. */
export function kindOf(f: Pick<FieldField, 'dataType' | 'domain'>): Kind {
  if (f.domain?.type === 'coded') return 'choice'
  switch (f.dataType) {
    case 'integer':
    case 'decimal':
      return 'number'
    case 'date':
      return 'date'
    case 'boolean':
      return 'yesno'
    default:
      return 'text'
  }
}

/** The form of a dataset without a form of its own: one question for each column. */
export const itemsOfSchema = (fields: FieldField[]): Item[] =>
  fields.map((f) => ({
    id: f.name,
    key: f.name,
    type: kindOf(f),
    label: f.alias || f.name,
    hint: f.description,
    required: f.nullable === false,
    column: f.name,
    domain: f.domain,
    defaultValue: f.defaultValue,
    integer: f.dataType === 'integer',
    toggle: true
  }))

/** The answers a form opens with. */
export function startValues(items: Item[], now = new Date()): Record<string, unknown> {
  const start = (q: Item) => {
    if (q.type !== 'date') return q.defaultValue
    const day = localDate(now)
    if (q.autofill === 'now' && q.time) return fromLocalInput(toLocalInput(now.toISOString()))
    const date = q.autofill ? day : q.defaultValue
    return q.time && date && !hasTime(date) ? fromLocalInput(toLocalInput(date)) : date
  }
  return Object.fromEntries(
    items.flatMap((q) => {
      const v = hasColumn(q.type) ? start(q) : null
      return v === undefined || v === null ? [] : [[q.key, v]]
    })
  )
}

const conditionsOf = (s: ShowIf | undefined) => (!s ? [] : 'all' in s ? s.all : s.any)
export { conditionsOf }

const blank = (v: unknown) => v === undefined || v === null || v === ''

export function isAnswered(q: Item, a: Answers): boolean {
  if (!isFile(q.type)) return !blank(a.values[q.key])
  // What cannot be checked must not stop anyone from saving.
  return !!a.files[q.id]?.length || a.kept === 'unknown' || !!a.kept?.[q.id]
}

function same(q: Item, answer: unknown, value: unknown): boolean {
  if (blank(answer) || blank(value)) return blank(answer) && blank(value)
  if (q.type === 'number') return Number(answer) === Number(value)
  // A condition names a day, also when the question asks for the time.
  if (q.type === 'date') return String(answer).slice(0, 10) === String(value).slice(0, 10)
  return String(answer) === String(value)
}

/**
 * The ids of the questions that show. The answer of a hidden question counts as empty for the
 * conditions of others, although it is remembered while the form is open.
 */
export function visibleIds(items: Item[], a: Answers): Set<string> {
  const all = new Map(items.map((q) => [q.id, q]))
  const known = new Map<string, boolean>()
  const shows = (q: Item): boolean => {
    const before = known.get(q.id)
    if (before !== undefined) return before
    // A circle cannot be published; in a draft it shows rather than hides everything.
    known.set(q.id, true)
    const met = (c: Condition) => {
      const other = all.get(c.question)
      if (!other) return true // removed meanwhile: do not hide a question for good
      const on = shows(other)
      const filled = on && isAnswered(other, a)
      if (c.op === 'filled') return filled
      if (c.op === 'empty') return !filled
      const equal = same(other, on ? a.values[other.key] : null, c.value)
      return c.op === 'eq' ? equal : !equal
    }
    const s = q.showIf
    const on = !s || ('all' in s ? s.all.every(met) : s.any.some(met))
    known.set(q.id, on)
    return on
  }
  return new Set(items.filter(shows).map((q) => q.id))
}

/**
 * Why the answers cannot be saved, with the questions to mark. `asksPlace` says which location
 * questions are answered in the form itself; in GeoHub Field the map does that.
 */
export function check(
  items: Item[],
  a: Answers,
  asksPlace: (q: Item) => boolean = () => false
): { bad: string[]; why: string } | null {
  const visible = visibleIds(items, a)
  const asked = items.filter(
    (q) => visible.has(q.id) && q.type !== 'section' && (q.type !== 'location' || asksPlace(q))
  )
  const refuse = (which: Item[], why: string) => ({ bad: which.map((q) => q.id), why })
  const missing = asked.filter((q) => q.required && !isAnswered(q, a))
  if (missing.length)
    return refuse(
      missing,
      tx('Wajib diisi: {f}', 'Required: {f}', { f: missing.map((q) => q.label).join(', ') })
    )
  const outside = asked.filter((q) => {
    const v = a.values[q.key]
    if (q.domain?.type !== 'range' || blank(v)) return false
    const n = Number(v)
    return (q.domain.min != null && n < q.domain.min) || (q.domain.max != null && n > q.domain.max)
  })
  if (outside.length)
    return refuse(
      outside,
      tx('Di luar rentang: {f}', 'Out of range: {f}', {
        f: outside.map((q) => q.label).join(', ')
      })
    )
  return null
}
