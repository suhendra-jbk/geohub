import type { GridLayout } from './types'

type Item = GridLayout[number]

const mirror = (l: GridLayout, cols: number): GridLayout =>
  l.map((x) => ({ ...x, x: cols - x.x - x.w }))

/** Moves the right edge of `id` to `right`; null when what stands beside it has no room left. */
function growRight(start: GridLayout, id: string, right: number, cols: number): GridLayout | null {
  const out = new Map(start.map((l) => [l.i, { ...l }]))
  const grown = out.get(id)!
  grown.w = right - grown.x
  const from = new Map(start.map((l) => [l.i, l]))
  const queue: Item[] = [grown]
  for (let a = queue.shift(); a; a = queue.shift()) {
    const was = from.get(a.i)!
    const edge = a.x + a.w
    if (edge > cols) return null
    for (const l of start) {
      const b = out.get(l.i)!
      const beside = l.x >= was.x + was.w && l.y < was.y + was.h && was.y < l.y + l.h
      if (!beside || b.x >= edge) continue
      // Gives way by getting narrower; at its smallest it moves on and pushes the next one.
      const end = b.x + b.w
      b.x = edge
      b.w = Math.max(end - edge, Math.min(l.minW ?? 1, l.w))
      if (b.x + b.w > l.x + l.w) queue.push(b)
    }
  }
  return [...out.values()]
}

/**
 * The layout after `item` got a new size or place by dragging its left or right edge: the widgets on
 * that side get narrower instead of moving below. The edge stops where they are all at their smallest.
 * Always worked out from the layout at the start of the drag, so dragging back restores them.
 */
export function resizeBeside(start: GridLayout, item: Item, cols: number): GridLayout {
  const was = start.find((l) => l.i === item.i)
  if (!was) return start
  const left = item.x < was.x
  const base = left ? mirror(start, cols) : start
  const wasRight = left ? cols - was.x : was.x + was.w
  const wanted = Math.min(cols, left ? cols - item.x : was.x + item.w)
  for (let right = wanted; right > wasRight; right--) {
    const grown = growRight(base, item.i, right, cols)
    if (!grown) continue
    const next = left ? mirror(grown, cols) : grown
    return next.map((l) => (l.i === item.i ? { ...l, y: item.y, h: item.h } : l))
  }
  // No room at all, or not wider than before.
  const size = wanted > wasRight ? { x: was.x, w: was.w } : { x: item.x, w: item.w }
  return start.map((l) => (l.i === item.i ? { ...l, ...size, y: item.y, h: item.h } : { ...l }))
}
