import { expect, it } from 'vitest'
import { movedTo } from './useDragSort'

it('moves an item to the index it gets', () => {
  const items = ['a', 'b', 'c', 'd'].map((id) => ({ id }))
  const order = (id: string, index: number) =>
    movedTo(items, id, index)
      .map((x) => x.id)
      .join('')
  expect(order('a', 2)).toBe('bcad')
  expect(order('d', 0)).toBe('dabc')
  expect(order('b', 3)).toBe('acdb')
  expect(order('b', 1)).toBe('abcd')
  expect(movedTo(items, 'x', 0)).toBe(items)
})
