import { useState, type DragEvent } from 'react'
import type { Kind } from '../../forms/model'

const DRAG = 'application/x-geohub-question'

const NEW = 'application/x-geohub-question-type'

/** For a type of question in the palette. */
export const dragNew = (kind: Kind) => ({
  draggable: true,
  onDragStart: (e: DragEvent) => {
    e.dataTransfer.setData(NEW, kind)
    e.dataTransfer.effectAllowed = 'copy'
  }
})

/**
 * Dragging questions to another place, and new ones from the palette. The first children of the
 * list are the questions.
 */
export function useArrange(
  ids: string[],
  onMove: (id: string, index: number) => void,
  onAdd: (kind: Kind, index: number) => void
) {
  /** The question it would land before; the length of the list for the end. */
  const [at, setAt] = useState<number | null>(null)
  return {
    /** For the list. */
    list: {
      onDragOver: (e: DragEvent<HTMLElement>) => {
        const { types } = e.dataTransfer
        if (!types.includes(DRAG) && !types.includes(NEW)) return
        e.preventDefault()
        const rows = Array.from(e.currentTarget.children).slice(0, ids.length)
        const i = rows.findIndex((r) => {
          const box = r.getBoundingClientRect()
          return e.clientY < box.top + box.height / 2
        })
        setAt(i < 0 ? rows.length : i)
      },
      onDragLeave: (e: DragEvent<HTMLElement>) =>
        !e.currentTarget.contains(e.relatedTarget as Node | null) && setAt(null),
      onDrop: (e: DragEvent<HTMLElement>) => {
        const id = e.dataTransfer.getData(DRAG)
        const kind = e.dataTransfer.getData(NEW)
        const from = ids.indexOf(id)
        setAt(null)
        if (at === null || (from < 0 && !kind)) return
        e.preventDefault()
        if (kind) onAdd(kind as Kind, at)
        else onMove(id, at > from ? at - 1 : at)
      }
    },
    /** For the question. */
    drag: (id: string) => ({
      draggable: true,
      onDragStart: (e: DragEvent) => {
        e.dataTransfer.setData(DRAG, id)
        e.dataTransfer.effectAllowed = 'move'
      },
      onDragEnd: () => setAt(null)
    }),
    /** Shows where it lands. */
    mark: (index: number) =>
      at === index ? 'drop-before' : at === ids.length && index === at - 1 ? 'drop-after' : ''
  }
}
