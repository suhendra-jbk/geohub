// @vitest-environment happy-dom
import { act } from 'react-dom/test-utils'
import { useState } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { draw, erase, type } from '../../test/dom'
import { NumberBox, readNumber, typable } from './NumberBox'

afterEach(erase)

it('reads what people type', () => {
  expect(readNumber(' 1,25 ', 0, 10, 1)).toBe(1.3)
  expect(readNumber('37', 0, 30, 0)).toBe(30)
  expect(readNumber('-2', -1, 1, 2)).toBe(-1)
  for (const t of ['', '-', 'abc', '1.2.3']) expect(readNumber(t, 0, 10, 0)).toBeNull()
})

it('takes only what can become a number', () => {
  expect(typable('12abc', 0, 0)).toBe('12')
  expect(typable('1,5 px', 0, 1)).toBe('1,5')
  expect(typable('', 0, 0)).toBe('')
  expect(typable('-', -1, 2)).toBe('-')
  // A decimal or a minus where there is none, or two of them.
  expect(typable('1.5', 0, 0)).toBeNull()
  expect(typable('-3', 0, 1)).toBeNull()
  expect(typable('1.2.3', 0, 2)).toBeNull()
  expect(typable('1-2', -5, 0)).toBeNull()
})

it('counts a number when it is finished, not while it is typed', async () => {
  const change = vi.fn()
  function Box() {
    const [v, set] = useState(8)
    return (
      <NumberBox
        label="Ukuran"
        value={v}
        min={2}
        max={30}
        step={1}
        unit=" px"
        onChange={(n) => (change(n), set(n))}
      />
    )
  }
  const input = (await draw(<Box />)).querySelector('input')!
  const press = (key: string) =>
    act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
    })
  await type(input, '1')
  expect(change).not.toHaveBeenCalled()
  await type(input, '12')
  await press('Enter')
  expect(change.mock.calls).toEqual([[12]])
  await type(input, 'abc')
  await press('Enter')
  expect(input.value).toBe('12')
  await type(input, '20')
  await press('Escape')
  expect(input.value).toBe('12')
  await press('ArrowUp')
  await type(input, '99')
  await act(async () => {
    input.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
  })
  expect(change.mock.calls).toEqual([[12], [13], [30]])
})
