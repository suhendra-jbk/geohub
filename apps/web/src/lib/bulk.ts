/** What the API gets at once from one browser. */
const AT_ONCE = 4

/** Runs something for every item, a few at a time. One that fails does not stop the others. */
export async function runForAll<T>(
  items: T[],
  run: (item: T) => Promise<unknown>,
  onDone: (done: number) => void = () => {}
): Promise<{ item: T; error: unknown }[]> {
  const failed: { item: T; error: unknown }[] = []
  const queue = [...items]
  let done = 0
  const worker = async () => {
    for (let item = queue.shift(); item !== undefined; item = queue.shift()) {
      try {
        await run(item)
      } catch (error) {
        failed.push({ item, error })
      }
      onDone(++done)
    }
  }
  await Promise.all(Array.from({ length: AT_ONCE }, worker))
  return failed
}
