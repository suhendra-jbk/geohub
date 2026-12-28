import { expect, it } from 'vitest'
import { fromLocalInput, hasTime, localDate, toLocalInput } from './dateTime'

it('keeps the moment and the local date', () => {
  const stored = fromLocalInput('2026-12-28T06:30')
  expect(stored).toMatch(/^2026-12-28T06:30[+-]\d{2}:\d{2}$/)
  expect(new Date(stored).getTime()).toBe(new Date(2026, 11, 28, 6, 30).getTime())
  expect(toLocalInput(stored)).toBe('2026-12-28T06:30')
  expect(localDate(new Date(2026, 0, 5, 23, 59))).toBe('2026-01-05')
})

it('takes a date alone as the start of that day', () => {
  expect(toLocalInput('2026-12-28')).toBe('2026-12-28T00:00')
  expect([toLocalInput(''), toLocalInput(null), toLocalInput('besok'), fromLocalInput('')]).toEqual(
    ['', '', '', '']
  )
})

it('knows whether there is a time', () => {
  expect(
    ['2026-12-28T08:30+07:00', '2026-12-28 08:30:00', '2026-12-28T10:00:00Z'].map(hasTime)
  ).toEqual([true, true, true])
  expect(['2026-12-28', '2026-12-28T00:00:00Z', '2026-12-28T00:00', null].map(hasTime)).toEqual([
    false,
    false,
    false,
    false
  ])
})
