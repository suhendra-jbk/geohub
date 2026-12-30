import { useRef, useState, type CSSProperties, type PointerEvent } from 'react'

/** Movement, in pixels, that makes a press a drag and not a click. */
const START = 5
/** So near the edge of the scrolled box it scrolls along. */
const EDGE = 40

/** The list with one item moved to a new index. */
export function movedTo<T extends { id: string }>(items: T[], id: string, index: number): T[] {
  const item = items.find((x) => x.id === id)
  if (!item) return items
  const rest = items.filter((x) => x !== item)
  return [...rest.slice(0, index), item, ...rest.slice(index)]
}

const scrollerOf = (el: Element | null): Element | null =>
  !el || (el.scrollHeight > el.clientHeight && /auto|scroll/.test(getComputedStyle(el).overflowY))
    ? el
    : scrollerOf(el.parentElement)

/**
 * Sorting a list by dragging, with a mouse, a pen or a finger. The children of the list are the
 * items, in the order of `ids`. A finger has to take the grip (`data-grip`): elsewhere it scrolls.
 * A mouse can take all of `data-drag`, except the controls in it.
 */
export function useDragSort(ids: string[], onMove: (id: string, index: number) => void) {
  const press = useRef<{ id: string; x: number; y: number; top: number } | null>(null)
  /** What is dragged, how far, and its index when it is dropped now. */
  const [drag, setDrag] = useState<{ id: string; by: number; to: number } | null>(null)
  const stop = () => {
    press.current = null
    setDrag(null)
  }
  const from = drag ? ids.indexOf(drag.id) : -1
  return {
    /** For the list. */
    list: {
      onPointerDown: (e: PointerEvent<HTMLElement>) => {
        const el = e.target as Element
        const grip = el.closest('[data-grip]')
        const free =
          e.pointerType === 'mouse' && el.closest('[data-drag]') && !el.closest('button, label')
        const i = Array.from(e.currentTarget.children).findIndex((c) => c.contains(el))
        if (e.button !== 0 || !e.isPrimary || !ids[i] || !(grip || free)) return
        const { top } = e.currentTarget.getBoundingClientRect()
        press.current = { id: ids[i], x: e.clientX, y: e.clientY, top }
      },
      onPointerMove: (e: PointerEvent<HTMLElement>) => {
        const p = press.current
        if (!p || !e.isPrimary) return
        const list = e.currentTarget
        if (!drag) {
          if (Math.hypot(e.clientX - p.x, e.clientY - p.y) < START) return
          // From here on the list gets the events, so the drop is not a click on the item.
          list.setPointerCapture(e.pointerId)
        }
        const box = scrollerOf(list)
        const edge = box?.getBoundingClientRect()
        if (box && edge && e.clientY < edge.top + EDGE) box.scrollTop -= 8
        if (box && edge && e.clientY > edge.bottom - EDGE) box.scrollTop += 8
        const above = Array.from(list.children).filter((c, i) => {
          const r = c.getBoundingClientRect()
          return ids[i] !== p.id && r.top + r.height / 2 < e.clientY
        })
        const scrolled = p.top - list.getBoundingClientRect().top
        setDrag({ id: p.id, by: e.clientY - p.y + scrolled, to: above.length })
      },
      onPointerUp: () => {
        if (drag && drag.to !== from) onMove(drag.id, drag.to)
        stop()
      },
      onPointerCancel: stop
    },
    /** For the item at this index: whether it is dragged, or where the dragged one lands. */
    item: (index: number): { className: string; style?: CSSProperties } => {
      if (!drag) return { className: '' }
      if (index === from)
        return { className: 'dragging', style: { transform: `translateY(${drag.by}px)` } }
      // The index among the others.
      const i = index > from ? index - 1 : index
      if (drag.to === from) return { className: '' }
      if (i === drag.to) return { className: 'drop-before' }
      return { className: i === drag.to - 1 && i === ids.length - 2 ? 'drop-after' : '' }
    }
  }
}
