import { describe, expect, it } from 'vitest'
import {
  check,
  itemsOf,
  startValues,
  visibleIds,
  type Answers,
  type Condition,
  type Kind,
  type Question
} from './model'

const q = (id: string, type: Kind = 'text', over: Partial<Question> = {}): Question => ({
  id,
  type,
  label: id.toUpperCase(),
  column: id,
  ...over
})
const answers = (values: Answers['values'] = {}, files: Answers['files'] = {}): Answers => ({
  values,
  files
})
const seen = (questions: Question[], a: Answers) => [...visibleIds(itemsOf({ questions }), a)]
const when = (...all: Condition[]) => ({ showIf: { all } })

describe('conditions', () => {
  const shows = (type: Kind, c: Omit<Condition, 'question'>, value: unknown) =>
    seen(
      [q('a', type), q('b', 'text', when({ question: 'a', ...c }))],
      answers({ a: value })
    ).includes('b')

  it('compares by the type of the answer', () => {
    expect(shows('number', { op: 'eq', value: 5 }, '5.0')).toBe(true) // inputs give text
    expect(shows('yesno', { op: 'eq', value: false }, false)).toBe(true)
    expect(shows('yesno', { op: 'eq', value: false }, undefined)).toBe(false) // not answered yet
    expect(shows('text', { op: 'eq', value: 'x' }, 'X')).toBe(false)
  })
  it('takes no answer as different from any value', () => {
    expect(shows('text', { op: 'ne', value: 'x' }, null)).toBe(true)
    expect(shows('text', { op: 'ne', value: 'x' }, 'x')).toBe(false)
    expect(shows('text', { op: 'empty' }, '')).toBe(true)
    expect(shows('number', { op: 'filled' }, 0)).toBe(true)
  })
  it('joins with all or any', () => {
    const c: Condition[] = [
      { question: 'a', op: 'filled' },
      { question: 'b', op: 'filled' }
    ]
    const form = (showIf: Question['showIf']) => [q('a'), q('b'), q('c', 'text', { showIf })]
    expect(seen(form({ all: c }), answers({ a: 1 }))).toEqual(['a', 'b'])
    expect(seen(form({ any: c }), answers({ a: 1 }))).toEqual(['a', 'b', 'c'])
  })
  it('counts a photo as an answer', () => {
    const form = [q('foto', 'photo'), q('b', 'text', when({ question: 'foto', op: 'filled' }))]
    expect(seen(form, answers())).toEqual(['foto'])
    expect(seen(form, answers({}, { foto: [new File(['x'], 'x.jpg')] }))).toEqual(['foto', 'b'])
  })
  it('takes the answer of a hidden question as empty', () => {
    const form = [
      q('a', 'yesno'),
      q('b', 'text', when({ question: 'a', op: 'eq', value: true })),
      q('c', 'text', when({ question: 'b', op: 'eq', value: 'x' }))
    ]
    expect(seen(form, answers({ a: true, b: 'x' }))).toEqual(['a', 'b', 'c'])
    expect(seen(form, answers({ a: false, b: 'x' }))).toEqual(['a'])
  })
  it('ends when questions depend on each other in a circle', () => {
    const form = [
      q('a', 'text', when({ question: 'b', op: 'filled' })),
      q('b', 'text', when({ question: 'a', op: 'filled' }))
    ]
    expect(() => seen(form, answers())).not.toThrow()
  })
})

describe('check', () => {
  const refused = (questions: Question[], a: Answers) => check(itemsOf({ questions }), a)?.bad

  it('asks only for what shows', () => {
    const form = [
      q('a', 'yesno', { required: true }),
      q('b', 'text', { required: true, ...when({ question: 'a', op: 'eq', value: true }) })
    ]
    expect(refused(form, answers())).toEqual(['a'])
    expect(refused(form, answers({ a: false }))).toBeUndefined()
    expect(refused(form, answers({ a: true }))).toEqual(['b'])
  })
  it('asks for a required photo and signature', () => {
    const form = [q('f', 'photo', { required: true }), q('s', 'signature', { required: true })]
    const file = [new File(['x'], 'x.png')]
    expect(refused(form, answers())).toEqual(['f', 's'])
    expect(refused(form, answers({}, { f: file, s: [] }))).toEqual(['s'])
    expect(refused(form, answers({}, { f: file, s: file }))).toBeUndefined()
  })
  it('uses the range of the dataset, unless the draft has another one', () => {
    const schema = [
      { name: 'n', dataType: 'integer', domain: { type: 'range' as const, min: 1, max: 5 } }
    ]
    const bad = (over: Partial<Question>, n: unknown) =>
      check(itemsOf({ questions: [q('n', 'number', over)] }, schema), answers({ n }))?.bad
    expect(bad({}, '6')).toEqual(['n'])
    expect(bad({}, '')).toBeUndefined()
    expect(bad({ domain: { type: 'range', min: 1, max: 9 } }, '6')).toBeUndefined()
    expect(bad({ domain: null }, '6')).toBeUndefined()
  })
})

describe('start values', () => {
  const now = new Date(2026, 11, 28, 6, 5)
  const start = (over: Partial<Question>, type: Kind = 'date') =>
    startValues(itemsOf({ questions: [q('a', type, over)] }), now).a
  it('of a date are now, today or a fixed date', () => {
    expect(start({ autofill: 'now', time: true })).toMatch(/^2026-12-28T06:05[+-]/)
    expect(start({ autofill: 'today' })).toBe('2026-12-28')
    expect(start({ autofill: 'now' })).toBe('2026-12-28')
    expect(start({ autofill: 'today', time: true })).toMatch(/^2026-12-28T00:00[+-]/)
    expect(start({ defaultValue: '2027-01-01' })).toBe('2027-01-01')
    expect(start({ autofill: 'today', defaultValue: '2027-01-01' })).toBe('2026-12-28')
    expect(start({})).toBeUndefined()
  })
  it('keep no and 0', () => {
    expect(start({ defaultValue: false }, 'yesno')).toBe(false)
    expect(start({ defaultValue: 0 }, 'number')).toBe(0)
  })
  it('a condition on a date looks at the day', () => {
    const list = [
      q('a', 'date', { time: true }),
      q('b', 'text', when({ question: 'a', op: 'eq', value: '2026-12-28' }))
    ]
    expect(seen(list, answers({ a: '2026-12-28T06:05+07:00' }))).toContain('b')
  })
})

it('asks for the location only where the form itself has the map', () => {
  const list = itemsOf({ questions: [q('l', 'location', { required: true })] })
  expect(check(list, answers())).toBeNull()
  expect(check(list, answers(), () => true)?.bad).toEqual(['l'])
  const place = { geometry: { type: 'Point', coordinates: [1, 2] }, accuracy: null }
  expect(check(list, answers({ l: place }), () => true)).toBeNull()
})
