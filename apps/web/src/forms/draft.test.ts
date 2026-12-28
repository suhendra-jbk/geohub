import { describe, expect, it } from 'vitest'
import type { SchemaField } from '../services/api'
import {
  changesTo,
  circle,
  codeIsFixed,
  columnName,
  copyOf,
  fromDataset,
  insertAfter,
  moveTo,
  relabelChoice,
  retype,
  setChoices,
  newQuestion,
  patch,
  problems,
  recodeChoice,
  relabel,
  removeChoice,
  retypeCodes,
  type Target
} from './draft'
import type { Definition, Question } from './model'
import { formTemplates } from './templates'

const fields: (SchemaField & { relation?: string })[] = [
  { name: 'kode', alias: 'Kode aset', dataType: 'text', nullable: false, description: 'Di plat' },
  {
    name: 'kondisi',
    dataType: 'text',
    domain: { type: 'coded', values: [{ code: 'b', label: 'Baik' }] }
  },
  { name: 'tinggi', dataType: 'decimal', domain: { type: 'range', min: 0, max: 9 } },
  { name: 'aktif', dataType: 'boolean' },
  { name: 'induk', dataType: 'text', nullable: false, relation: 'r1' },
  { name: '_sistem', dataType: 'text' }
]
const target: Target = { title: 'Hidran', fields, geometry: 'Point' }
const texts = (d: Definition, t: Target | null = target, before: Definition | null = null) =>
  problems(d, t, before).map((p) => p.text)
const d = (...questions: Question[]): Definition => ({ questions })
const text = (id: string, over: Partial<Question> = {}): Question => ({
  id,
  type: 'text',
  label: id,
  column: id,
  ...over
})

describe('columns', () => {
  it('are named after the label', () => {
    expect(columnName('Kondisi Pompa (%)', [])).toBe('kondisi_pompa')
    expect(columnName('Élan 2', ['ELAN_2'])).toBe('elan_2_2')
    expect(columnName('2026', [])).toBe('k_2026')
    expect(columnName('???', [])).toBe('kolom')
  })
  it('follow the label until the dataset has them, or the author chose a name', () => {
    const own = d(newQuestion('text', d(), null))
    const id = own.questions[0].id
    expect(relabel(own, id, 'Nama', null).questions[0]).toMatchObject({ column: 'nama' })
    const chosen = patch(own, id, { column: 'nm' })
    expect(relabel(chosen, id, 'Nama', null).questions[0]).toMatchObject({ column: 'nm' })
    const kept = d(text('kode', { label: 'Kode' }))
    expect(relabel(kept, 'kode', 'Nomor', target).questions[0]).toMatchObject({
      label: 'Nomor',
      column: 'kode'
    })
  })
})

describe('from a dataset', () => {
  it('asks for its location and columns, without keys and system columns', () => {
    const made = fromDataset(target)
    expect(made.questions.map((q) => [q.type, q.label, !!q.required])).toEqual([
      ['location', 'Lokasi', true],
      ['text', 'Kode aset', true],
      ['choice', 'kondisi', false],
      ['number', 'tinggi', false],
      ['yesno', 'aktif', false]
    ])
    expect(made.questions[1].hint).toBe('Di plat')
    // Choices and ranges stay in the schema: nothing is copied, nothing changes.
    expect(changesTo(made, target)).toEqual({ added: [], changed: [] })
    expect(texts(made)).toEqual([])
  })
  it('has no location for a table', () => {
    const table = { ...target, geometry: null }
    expect(fromDataset(table).questions.some((q) => q.type === 'location')).toBe(false)
    expect(texts(fromDataset(table), table)).toEqual([])
  })
})

it('every template can be published as it is, with ids and columns of its own', () => {
  for (const t of formTemplates()) {
    const [a, b] = [t.build(), t.build()]
    expect(texts(a, null)).toEqual([])
    expect(a.questions[0].id).not.toBe(b.questions[0].id)
  }
  const places = formTemplates().map((t) => t.build().questions.map((q) => q.type))
  expect(places.map((k) => k.includes('location'))).toEqual([true, true, false])
  expect(places[2]).toContain('signature')
})

describe('changing the order', () => {
  const three = d(text('a'), text('b'), text('c'))
  const ids = (x: Definition) => x.questions.map((q) => q.id).join('')
  it('moves and inserts', () => {
    expect(ids(moveTo(three, 'a', 2))).toBe('bca')
    expect(ids(moveTo(three, 'c', 0))).toBe('cab')
    expect(moveTo(three, 'a', -1)).toBe(three)
    expect(ids(insertAfter(three, 'a', text('x')))).toBe('axbc')
    expect(ids(insertAfter(three, null, text('x')))).toBe('abcx')
  })
  it('a copy has its own column, with the choices of the first', () => {
    const form = d(text('q', { type: 'choice', column: 'kondisi', label: 'Kondisi' }))
    expect(copyOf(form, 'q', target)).toMatchObject({
      column: 'kondisi_salinan',
      domain: fields[1].domain
    })
    expect(copyOf(d(text('l', { type: 'location' })), 'l', null)).toBeNull()
  })
})

describe('choices', () => {
  const form = d(
    text('q', { type: 'choice', column: 'kondisi', label: 'Kondisi' }),
    text('b', { showIf: { any: [{ question: 'q', op: 'eq', value: 'baru' }] } })
  )
  const two = setChoices(form, 'q', [
    { code: 'b', label: 'Baik' },
    { code: 'baru', label: 'Baru' }
  ])
  const values = (x: Definition) =>
    (x.questions[0].domain as { values: { code: string; label: string }[] }).values
  it('the label follows the code until it is written by hand', () => {
    const blank = setChoices(form, 'q', [{ code: '', label: '' }])
    const typed = recodeChoice(blank, 'q', 0, 'RB', target)
    expect(values(typed)).toEqual([{ code: 'RB', label: 'RB' }])
    const named = relabelChoice(typed, 'q', 0, 'Rusak berat', target)
    expect(values(named)).toEqual([{ code: 'RB', label: 'Rusak berat' }])
    expect(values(recodeChoice(named, 'q', 0, 'RB1', target))).toEqual([
      { code: 'RB1', label: 'Rusak berat' }
    ])
  })
  it('conditions follow a new code, but never to another choice', () => {
    const uses = (x: Definition) =>
      (x.questions[1].showIf as { any: { value: string }[] }).any[0].value
    expect(uses(recodeChoice(two, 'q', 1, 'n', target))).toBe('n')
    const twin = recodeChoice(two, 'q', 1, 'b', target) // typing over the code of the first
    expect(texts(twin, null)).toContainEqual(expect.stringContaining('dipakai dua kali'))
    expect(uses(recodeChoice(twin, 'q', 1, 'bn', target))).toBe('baru') // reported, not guessed
  })
  it('can be numbers, with conditions and the default value following', () => {
    const start = patch(two, 'q', { column: 'x', defaultValue: 'baru' })
    const typed = retypeCodes(start, 'q', 'integer')
    const codes = values(typed).map((v) => v.code) as unknown[]
    expect(codes).toEqual([1, 2])
    expect(typed.questions[0]).toMatchObject({ dataType: 'integer', defaultValue: 2 })
    expect((typed.questions[1].showIf as { any: { value: unknown }[] }).any[0].value).toBe(2)
    expect(values(typed).map((v) => v.label)).toEqual(values(two).map((v) => v.label))
    const odd = recodeChoice(typed, 'q', 0, 1.5, target)
    expect(texts(odd, null)).toContainEqual(expect.stringContaining('harus bilangan bulat'))
    const back = retypeCodes(typed, 'q', 'text')
    expect(values(back).map((v) => v.code)).toEqual(['1', '2'])
    // Text that is numbers already is kept.
    const years = setChoices(start, 'q', [
      { code: '2025', label: 'A' },
      { code: '2026', label: 'B' }
    ])
    expect(values(retypeCodes(years, 'q', 'integer')).map((v) => v.code)).toEqual([2025, 2026])
  })
  it('the default value follows a new code and goes with its choice', () => {
    const start = patch(two, 'q', { defaultValue: 'baru' })
    expect(recodeChoice(start, 'q', 1, 'n', target).questions[0].defaultValue).toBe('n')
    expect(removeChoice(start, 'q', 1, target).questions[0].defaultValue).toBeNull()
    expect(removeChoice(start, 'q', 0, target).questions[0].defaultValue).toBe('baru')
  })
  it('keep a code that the dataset has, and need one', () => {
    expect(codeIsFixed(two, 'q', 'b', target)).toBe(true)
    expect(codeIsFixed(two, 'q', 'baru', target)).toBe(false)
    const none = d(
      text('q', { type: 'choice', domain: { type: 'coded', values: [{ code: '', label: 'x' }] } })
    )
    expect(texts(none, null)).toEqual([expect.stringContaining('tanpa kode')])
  })
  it('that are gone are reported where a condition uses them', () => {
    const one = setChoices(two, 'q', [{ code: 'b', label: 'Baik' }])
    const table = { ...target, geometry: null, fields: fields.slice(1) }
    expect(texts(two, table)).toEqual([])
    expect(texts(one, table)).toEqual([expect.stringContaining('sudah tidak ada')])
  })
  it('another type starts without the old settings', () => {
    const number = retype(two, 'q', 'number')
    expect(number.questions[0]).toMatchObject({ type: 'number', domain: undefined })
    expect(texts(number, null)).toEqual([expect.stringContaining('belum punya nilai')])
  })
})

describe('problems', () => {
  const place: Question = { id: 'l', type: 'location', label: 'L', required: true }
  const kode = text('q1', { column: 'kode', required: true })

  it('names the column the dataset requires', () => {
    expect(texts(d(place))).toEqual([expect.stringContaining('“Kode aset” wajib')])
    expect(texts(d(place, { ...kode, required: false }))).toEqual([
      expect.stringContaining('harus wajib')
    ])
    const filled = fields.map((f) => (f.name === 'kode' ? { ...f, defaultValue: 'x' } : f))
    expect(texts(d(place), { ...target, fields: filled })).toEqual([])
  })
  it('needs one location for a spatial dataset and none for a table', () => {
    expect(texts(d(kode))).toEqual([expect.stringContaining('butuh pertanyaan lokasi')])
    expect(texts(d(place, kode, { ...place, id: 'l2' }))).toHaveLength(1)
    expect(texts(d(place, kode), { ...target, geometry: null })).toHaveLength(1)
  })
  it('finds a circle of conditions', () => {
    const on = (id: string, other: string) =>
      text(id, { showIf: { any: [{ question: other, op: 'filled' }] } })
    const round = d(on('a', 'b'), on('b', 'c'), on('c', 'a'), on('x', 'a'))
    expect(circle(round)?.map((q) => q.id)).toEqual(['a', 'b', 'c'])
    expect(texts(round, null)).toEqual([expect.stringContaining('berputar')])
    expect(circle(d(text('a'), on('b', 'a')))).toBeNull()
  })
  it('sees conditions that are not finished or lost their question', () => {
    const on = (c: object) => text('b', { showIf: { all: [c as never] } })
    expect(texts(d(text('a'), on({ question: 'a', op: 'eq' })), null)).toHaveLength(1)
    expect(texts(d(text('a'), on({ question: 'gone', op: 'filled' })), null)).toHaveLength(1)
    expect(texts(d(text('a'), text('b', { showIf: { all: [] } })), null)).toHaveLength(1)
  })
  it('does not add a deleted column again', () => {
    const old = d(text('a', { column: 'lama' }))
    const table = { ...target, geometry: null, fields: [] }
    expect(texts(old, table, old)).toEqual([expect.stringContaining('sudah dihapus')])
    expect(texts(old, table)).toEqual([])
  })
  it('sees two questions for one column and an empty form', () => {
    expect(texts(d(text('a'), text('b', { column: 'A' })), null)).toHaveLength(1)
    expect(texts(d(), null)).toHaveLength(1)
  })
})

describe('default values', () => {
  const start = (over: Partial<Question>) => texts(d(text('q', over)), null)
  it('must be an answer the question takes', () => {
    const range = { type: 'range' as const, min: 1, max: 5 }
    expect(start({ type: 'number', domain: range, defaultValue: 5 })).toEqual([])
    expect(start({ type: 'number', domain: range, defaultValue: 6 })[0]).toContain(
      'di luar rentang'
    )
    expect(start({ type: 'number', integer: true, defaultValue: 1.5 })[0]).toContain(
      'bilangan bulat'
    )
    const domain = { type: 'coded' as const, values: [{ code: 'a', label: 'A' }] }
    expect(start({ type: 'choice', domain, defaultValue: 'b' })[0]).toContain('sudah tidak ada')
  })
  it('of a column of the dataset count as a change to it', () => {
    const q = text('q', { column: 'kode', required: true })
    expect(changesTo(d(q), target).changed).toEqual([])
    expect(changesTo(d({ ...q, defaultValue: 'x' }), target).changed).toHaveLength(1)
  })
})
