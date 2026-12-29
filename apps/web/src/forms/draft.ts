// Making and changing the questions of a form, for the Form Builder. The API decides about
// publishing (apps/api/src/forms.rs); `problems` says the same beforehand and in the user's language.
import type { FieldDomain, SchemaField } from '../services/api'
import { tx } from '../i18n'
import {
  conditionsOf,
  hasColumn,
  isFile,
  itemsOf,
  kindOf,
  type CodeType,
  type Condition,
  type Definition,
  type Item,
  type Kind,
  type Question
} from './model'

/** The dataset of a form, as far as the caller sees it. */
export interface Target {
  title: string
  fields: SchemaField[]
  /** Null for a table. */
  geometry: string | null
  extent?: [number, number, number, number] | null
}

export const kindLabel = (k: Kind) =>
  ({
    text: tx('Teks singkat', 'Short text'),
    longtext: tx('Teks panjang', 'Long text'),
    number: tx('Angka', 'Number'),
    choice: tx('Pilihan', 'Choice'),
    yesno: tx('Ya/tidak', 'Yes/no'),
    date: tx('Tanggal', 'Date'),
    photo: tx('Foto/lampiran', 'Photo/attachment'),
    signature: tx('Tanda tangan', 'Signature'),
    location: tx('Lokasi', 'Location'),
    section: tx('Judul bagian', 'Section title')
  })[k]

export const newQuestionId = () =>
  'q_' +
  Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) =>
    b.toString(16).padStart(2, '0')
  ).join('')

const slug = (text: string) =>
  text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40)
    .replace(/_+$/, '')

const unused = (base: string, taken: string[]) => {
  const used = new Set(taken.map((t) => t.toLowerCase()))
  for (let n = 1; ; n++) {
    const name = n === 1 ? base : `${base}_${n}`
    if (!used.has(name.toLowerCase())) return name
  }
}

/** A column name made from a label: letters, digits and _, starting with a letter. */
export function columnName(label: string, taken: string[]): string {
  const s = slug(label) || tx('kolom', 'column')
  return unused(/^[a-z]/.test(s) ? s : `k_${s}`, taken)
}

/** A code for the choices of a template. */
export const choiceCode = (label: string, taken: string[]) => unused(slug(label) || 'x', taken)

const columnsOf = (d: Definition, but?: string) =>
  d.questions.flatMap((q) => (q.column && q.id !== but ? [q.column] : []))

export function newQuestion(type: Kind, d: Definition, target: Target | null): Question {
  const label = kindLabel(type)
  const q: Question = { id: newQuestionId(), type, label }
  if (hasColumn(type))
    q.column = columnName(label, [...columnsOf(d), ...(target?.fields ?? []).map((f) => f.name)])
  if (type === 'choice') {
    const values = [1, 2].map((n) => tx('Pilihan {n}', 'Choice {n}', { n }))
    q.domain = {
      type: 'coded',
      values: values.map((label) => ({ code: label, label }))
    }
  }
  if (type === 'location') {
    q.required = true
    q.geometry = 'Point'
  }
  return q
}

export const patch = (d: Definition, id: string, change: Partial<Question>): Definition => ({
  questions: d.questions.map((q) => (q.id === id ? { ...q, ...change } : q))
})

/** A new label. The column follows it until the dataset has that column. */
export function relabel(d: Definition, id: string, label: string, target: Target | null) {
  const q = d.questions.find((x) => x.id === id)
  if (!q?.column || target?.fields.some((f) => f.name === q.column)) return patch(d, id, { label })
  const taken = [...columnsOf(d, id), ...(target?.fields ?? []).map((f) => f.name)]
  const own = q.column !== columnName(q.label, taken) // the author typed another name
  return patch(d, id, { label, ...(!own && { column: columnName(label, taken) }) })
}

/** Another type for a question that the dataset does not have yet. */
export function retype(d: Definition, id: string, type: Kind): Definition {
  const q = d.questions.find((x) => x.id === id)
  if (!q || q.type === type) return d
  const { domain } = newQuestion(type, { questions: [] }, null)
  const next = patch(d, id, {
    type,
    domain,
    integer: undefined,
    dataType: undefined,
    defaultValue: undefined,
    time: undefined,
    autofill: undefined
  })
  return onAnswer(next, id, () => undefined)
}

/** The conditions that compare with an answer of this question. */
const onAnswer = (
  d: Definition,
  id: string,
  value: (v: Condition['value']) => Condition['value']
): Definition => ({
  questions: d.questions.map((q) => {
    if (!conditionsOf(q.showIf).some((c) => c.question === id)) return q
    const list = conditionsOf(q.showIf).map((c) =>
      c.question === id ? { ...c, value: value(c.value) } : c
    )
    return { ...q, showIf: 'any' in q.showIf! ? { any: list } : { all: list } }
  })
})

type Choice = { code: string | number | boolean; label: string }

/** Its choices, from the draft or the dataset. */
export function choicesOf(d: Definition, id: string, target: Target | null): Choice[] {
  const domain = itemsOf(d, target?.fields).find((q) => q.id === id)?.domain
  return domain?.type === 'coded' ? domain.values : []
}

export const setChoices = (d: Definition, id: string, values: Choice[]) =>
  patch(d, id, { domain: { type: 'coded', values } })

/** The type of the codes: that of the column, or for a new one what the author chose. */
export const codeType = (d: Definition, id: string, target: Target | null): CodeType =>
  itemsOf(d, target?.fields).find((q) => q.id === id)?.dataType ?? 'text'

const isCode = (code: Choice['code'], type: CodeType) =>
  type === 'integer' ? Number.isInteger(code) : type === 'decimal' ? Number.isFinite(code) : true

/**
 * Another type for the codes of a new question. Codes that are not numbers are numbered from 1 and
 * keep their labels; conditions and the default value follow.
 */
export function retypeCodes(d: Definition, id: string, type: CodeType): Definition {
  const values = choicesOf(d, id, null)
  const asNumber = values.map((v) => (String(v.code).trim() === '' ? NaN : Number(v.code)))
  const fit = asNumber.every((n) => isCode(n, type)) && new Set(asNumber).size === values.length
  const codes = values.map((v, i) => (type === 'text' ? String(v.code) : fit ? asNumber[i] : i + 1))
  const to = (code: Condition['value'] | null) => {
    const i = values.findIndex((v) => v.code === code)
    return i < 0 ? code : codes[i]
  }
  const q = d.questions.find((x) => x.id === id)
  const next = patch(d, id, {
    dataType: type === 'text' ? undefined : type,
    domain: {
      type: 'coded',
      values: values.map((v, i) => ({ code: codes[i], label: v.label || String(v.code) }))
    },
    ...(q?.defaultValue != null && { defaultValue: to(q.defaultValue) })
  })
  return onAnswer(next, id, (v) => to(v) ?? undefined)
}

export function removeChoice(d: Definition, id: string, index: number, target: Target | null) {
  const values = choicesOf(d, id, target)
  const next = setChoices(
    d,
    id,
    values.filter((_, i) => i !== index)
  )
  return defaultOf(d, id, target) === values[index].code
    ? patch(next, id, { defaultValue: null })
    : next
}

const defaultOf = (d: Definition, id: string, target: Target | null) =>
  itemsOf(d, target?.fields).find((q) => q.id === id)?.defaultValue

/** Whether the dataset has this code already: records use it, so it stays. */
export function codeIsFixed(
  d: Definition,
  id: string,
  code: Choice['code'],
  target: Target | null
) {
  const column = d.questions.find((q) => q.id === id)?.column
  const kept = target?.fields.find((f) => f.name === column)?.domain
  return kept?.type === 'coded' && kept.values.some((v) => v.code === code)
}

/** Another code for a choice. Its label follows until the author writes one of its own. */
export function recodeChoice(
  d: Definition,
  id: string,
  index: number,
  code: Choice['code'],
  target: Target | null
): Definition {
  const values = choicesOf(d, id, target)
  const old = values[index]
  const follows = !old.label || old.label === String(old.code)
  const next = setChoices(
    d,
    id,
    values.map((v, i) => (i === index ? { code, label: follows ? String(code) : v.label } : v))
  )
  // Conditions follow, unless the code is (for now) also that of another choice: they would then
  // mean the other one. What is left behind is reported as a choice that is gone.
  const shared = values.some(
    (v, i) => i !== index && [String(old.code), String(code)].includes(String(v.code))
  )
  if (shared) return next
  const moved = onAnswer(next, id, (v) => (v === old.code ? code : v))
  return defaultOf(d, id, target) === old.code ? patch(moved, id, { defaultValue: code }) : moved
}

export const relabelChoice = (
  d: Definition,
  id: string,
  index: number,
  label: string,
  target: Target | null
) =>
  setChoices(
    d,
    id,
    choicesOf(d, id, target).map((v, i) => (i === index ? { ...v, label } : v))
  )

export function insertAfter(d: Definition, after: string | null, q: Question): Definition {
  const i = d.questions.findIndex((x) => x.id === after)
  const at = i < 0 ? d.questions.length : i + 1
  return { questions: [...d.questions.slice(0, at), q, ...d.questions.slice(at)] }
}

/** A copy with a column of its own; `null` for the location, of which there is only one. */
export function copyOf(d: Definition, id: string, target: Target | null): Question | null {
  const item = itemsOf(d, target?.fields).find((q) => q.id === id)
  const q = d.questions.find((x) => x.id === id)
  if (!q || !item || q.type === 'location') return null
  const label = q.label + tx(' (salinan)', ' (copy)')
  const copy: Question = { ...structuredClone(q), id: newQuestionId(), label }
  if (hasColumn(q.type)) {
    copy.column = columnName(label, [...columnsOf(d), ...(target?.fields ?? []).map((f) => f.name)])
    // What the dataset knows about the first column has to go to the new one.
    if (item.domain) copy.domain = structuredClone(item.domain)
    if (item.defaultValue != null) copy.defaultValue = item.defaultValue
    if (q.type === 'number') copy.integer = item.integer
    if (q.type === 'choice' && item.dataType !== 'text') copy.dataType = item.dataType
  }
  return copy
}

/** Puts a question at the place of another one. */
export function moveTo(d: Definition, id: string, index: number): Definition {
  const from = d.questions.findIndex((q) => q.id === id)
  if (from < 0 || index < 0 || index >= d.questions.length || from === index) return d
  const questions = [...d.questions]
  questions.splice(index, 0, ...questions.splice(from, 1))
  return { questions }
}

/** The questions for a dataset: its columns, without system columns and keys of relations. */
export function fromDataset(target: Target): Definition {
  const location: Question[] = target.geometry
    ? [{ id: newQuestionId(), type: 'location', label: tx('Lokasi', 'Location'), required: true }]
    : []
  return {
    questions: [
      ...location,
      ...target.fields
        .filter((f) => !f.name.startsWith('_') && !('relation' in f && f.relation))
        .map((f): Question => ({
          id: newQuestionId(),
          type: kindOf(f),
          label: f.alias || f.name,
          ...(f.description && { hint: f.description }),
          required: f.nullable === false,
          column: f.name
        }))
    ]
  }
}

/** The questions that depend on each other in a circle. */
export function circle(d: Definition): Question[] | null {
  const all = new Map(d.questions.map((q) => [q.id, q]))
  const done = new Set<string>()
  const visit = (id: string, path: string[]): Question[] | null => {
    const i = path.indexOf(id)
    if (i >= 0) return path.slice(i).map((p) => all.get(p)!)
    const q = all.get(id)
    if (!q || done.has(id)) return null
    for (const c of conditionsOf(q.showIf)) {
      const found = visit(c.question, [...path, id])
      if (found) return found
    }
    done.add(id)
    return null
  }
  for (const q of d.questions) {
    const found = visit(q.id, [])
    if (found) return found
  }
  return null
}

/** Whether a condition can look at this question. */
export const usable = (q: Question) => q.type !== 'section' && q.type !== 'location'

export interface Problem {
  /** The question it is about. */
  id?: string
  text: string
}

/** What keeps the form from being published. */
export function problems(
  d: Definition,
  target: Target | null,
  before: Definition | null
): Problem[] {
  const out: Problem[] = []
  const say = (text: string, q?: Question) => out.push({ id: q?.id, text })
  if (!d.questions.some((q) => q.type !== 'section'))
    say(tx('Formulir belum punya pertanyaan.', 'The form has no questions yet.'))

  const items = new Map(itemsOf(d, target?.fields).map((q) => [q.id, q]))
  const used = new Map<string, Question>()
  for (const q of d.questions) {
    if (!q.label.trim()) say(tx('Label masih kosong.', 'The label is empty.'), q)
    conditionProblems(q, items, (t) => say(t, q))
    if (!hasColumn(q.type)) continue
    const column = q.column ?? ''
    const twin = used.get(column.toLowerCase())
    if (twin && column)
      say(
        tx('Kolom “{c}” sudah dipakai “{q}”.', 'The column “{c}” is already used by “{q}”.', {
          c: column,
          q: twin.label
        }),
        q
      )
    used.set(column.toLowerCase(), q)
    columnProblems(items.get(q.id)!, column, target, before, (t) => say(t, q))
  }

  const round = circle(d)
  if (round)
    say(
      tx(
        'Syarat tampil saling berputar: {q}. Ubah salah satunya.',
        'These conditions depend on each other in a circle: {q}. Change one of them.',
        { q: round.map((q) => `“${q.label}”`).join(' → ') }
      ),
      round[0]
    )

  const places = d.questions.filter((q) => q.type === 'location')
  if (places.length > 1)
    say(tx('Hanya boleh ada satu lokasi.', 'Only one location is allowed.'), places[1])
  if (target && !target.geometry && places.length)
    say(
      tx(
        'Datasetnya tabel tanpa geometri, jadi tidak bisa ada pertanyaan lokasi.',
        'The dataset is a table without geometry, so there cannot be a location question.'
      ),
      places[0]
    )
  if (target?.geometry && !places.length)
    say(tx('Dataset ini butuh pertanyaan lokasi.', 'This dataset needs a location question.'))

  for (const f of target?.fields ?? [])
    if (
      f.nullable === false &&
      !('relation' in f && f.relation) &&
      f.defaultValue == null &&
      !used.has(f.name.toLowerCase())
    )
      say(
        tx(
          'Kolom “{c}” wajib di dataset, tetapi tidak ada pertanyaannya dan tidak punya nilai bawaan.',
          'The dataset requires “{c}”, but no question fills it in and it has no default value.',
          { c: f.alias || f.name }
        )
      )
  return out
}

function conditionProblems(q: Question, items: Map<string, Item>, say: (text: string) => void) {
  if (!q.showIf) return
  const conditions = conditionsOf(q.showIf)
  if (!conditions.length) say(tx('Syarat tampil belum diisi.', 'The condition is not filled in.'))
  for (const c of conditions) {
    const other = items.get(c.question)
    if (!other || !usable(other))
      say(
        tx(
          'Syarat tampil memakai pertanyaan yang sudah tidak ada.',
          'A condition uses a question that is no longer there.'
        )
      )
    else if (
      (c.op === 'eq' || c.op === 'ne') &&
      (isFile(other.type) || c.value === undefined || c.value === '')
    )
      say(
        tx('Syarat dari “{q}” belum punya nilai.', 'The condition on “{q}” has no value yet.', {
          q: other.label
        })
      )
    else if (
      (c.op === 'eq' || c.op === 'ne') &&
      other.type === 'choice' &&
      other.domain?.type === 'coded' &&
      !other.domain.values.some((v) => String(v.code) === String(c.value))
    )
      say(
        tx(
          'Syarat dari “{q}” memakai pilihan yang sudah tidak ada.',
          'The condition on “{q}” uses a choice that is no longer there.',
          { q: other.label }
        )
      )
  }
}

function columnProblems(
  q: Item,
  column: string,
  target: Target | null,
  before: Definition | null,
  say: (text: string) => void
) {
  const field = target?.fields.find((f) => f.name === column)
  if (q.type === 'choice') {
    const values = q.domain?.type === 'coded' ? q.domain.values : []
    if (!values.length) say(tx('Pilihannya belum ada.', 'It has no choices yet.'))
    else if (values.some((v) => !String(v.code).trim()))
      say(tx('Ada pilihan tanpa kode.', 'One of the choices has no code.'))
    // Codes the dataset had already are not judged here.
    const odd =
      field?.dataType === 'boolean'
        ? undefined
        : values.find(
            (v) =>
              String(v.code).trim() &&
              !isCode(v.code, q.dataType ?? 'text') &&
              !(
                field?.domain?.type === 'coded' &&
                field.domain.values.some((k) => k.code === v.code)
              )
          )
    if (odd)
      say(
        q.dataType === 'integer'
          ? tx('Kode “{c}” harus bilangan bulat.', 'The code “{c}” must be a whole number.', {
              c: String(odd.code)
            })
          : tx('Kode “{c}” harus angka.', 'The code “{c}” must be a number.', {
              c: String(odd.code)
            })
      )
    const codes = values.map((v) => String(v.code))
    const twice = codes.find((c, i) => c.trim() && codes.indexOf(c) !== i)
    if (twice)
      say(tx('Kode “{c}” dipakai dua kali.', 'The code “{c}” is used twice.', { c: twice }))
  }
  if (q.domain?.type === 'range') {
    const { min, max } = q.domain
    if (min != null && max != null && min > max)
      say(tx('Batas bawah melebihi batas atas.', 'The minimum is above the maximum.'))
  }
  const start = q.defaultValue
  if (start != null && !q.autofill) {
    const n = Number(start)
    if (
      q.domain?.type === 'coded' &&
      !q.domain.values.some((v) => String(v.code) === String(start))
    )
      say(
        tx(
          'Nilai bawaannya memakai pilihan yang sudah tidak ada.',
          'The default value uses a choice that is no longer there.'
        )
      )
    if (q.type === 'number' && q.integer && !Number.isInteger(n))
      say(tx('Nilai bawaan harus bilangan bulat.', 'The default value must be a whole number.'))
    if (
      q.domain?.type === 'range' &&
      ((q.domain.min != null && n < q.domain.min) || (q.domain.max != null && n > q.domain.max))
    )
      say(tx('Nilai bawaan di luar rentang.', 'The default value is out of range.'))
  }
  if (field) {
    if (field.nullable === false && (!q.required || q.showIf))
      say(
        tx(
          'Kolom “{c}” wajib di dataset, jadi pertanyaannya harus wajib dan selalu tampil.',
          'The dataset requires “{c}”, so the question must be required and always shown.',
          { c: column }
        )
      )
    const fits = kindOf({ dataType: field.dataType, domain: field.domain })
    const text = (k: Kind) => k === 'text' || k === 'longtext'
    if (q.type !== fits && q.type !== 'choice' && !(text(q.type) && text(fits)))
      say(
        tx('Kolom “{c}” tidak cocok untuk jenis ini.', 'The column “{c}” does not fit this type.', {
          c: column
        })
      )
    return
  }
  if (before?.questions.some((b) => b.id === q.id && b.column === column))
    return say(
      tx(
        'Kolom “{c}” sudah dihapus dari dataset. Hapus pertanyaan ini, atau beri nama kolom baru.',
        'The column “{c}” was deleted from the dataset. Remove this question, or give it a new column name.',
        { c: column }
      )
    )
  if (!/^[A-Za-z][A-Za-z0-9_]{0,62}$/.test(column))
    say(
      tx(
        'Nama kolom: huruf, angka, dan _, diawali huruf.',
        'Column name: letters, digits and _, starting with a letter.'
      )
    )
  else if (target?.fields.some((f) => f.name.toLowerCase() === column.toLowerCase()))
    say(
      tx('Dataset sudah punya kolom “{c}”.', 'The dataset already has a column “{c}”.', {
        c: column
      })
    )
}

type Setting = { domain?: FieldDomain | null; defaultValue?: Question['defaultValue'] }

/** What publishing changes in the dataset. */
export function changesTo(d: Definition, target: Target | null) {
  const items = itemsOf(d, target?.fields).filter((q) => hasColumn(q.type))
  const known = (q: Item) => target?.fields.find((f) => f.name === q.column)
  const differs = (a: Setting, b: Setting) =>
    JSON.stringify(a.domain ?? null) !== JSON.stringify(b.domain ?? null) ||
    (a.defaultValue ?? null) !== (b.defaultValue ?? null)
  return {
    added: items.filter((q) => !known(q)),
    changed: items.filter((q) => known(q) && differs(q, known(q)!))
  }
}
