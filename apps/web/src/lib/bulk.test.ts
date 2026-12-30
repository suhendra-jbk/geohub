import { expect, it } from 'vitest'
import { runForAll } from './bulk'

it('goes on after one that fails, and names it', async () => {
  const ran: number[] = []
  const done: number[] = []
  let now = 0
  let most = 0
  const failed = await runForAll(
    [1, 2, 3, 4, 5, 6, 7],
    async (n) => {
      most = Math.max(most, ++now)
      await Promise.resolve()
      now--
      ran.push(n)
      if (n === 3) throw new Error('no')
    },
    (n) => done.push(n)
  )
  expect(ran.sort()).toEqual([1, 2, 3, 4, 5, 6, 7])
  expect(failed.map((f) => f.item)).toEqual([3])
  expect(done).toEqual([1, 2, 3, 4, 5, 6, 7])
  expect(most).toBeLessThanOrEqual(4)
})
