// @vitest-environment happy-dom
import type { Map as MapLibreMap } from 'maplibre-gl'
import { expect, it, vi } from 'vitest'
import { hoverCursor } from './mapCursor'

it('shows a pointer on a feature, and the hand of the map while it is dragged', () => {
  vi.stubGlobal('requestAnimationFrame', (run: () => void) => (run(), 1))
  const canvas = document.createElement('canvas')
  const on: Record<string, (e?: unknown) => void> = {}
  const map = {
    getCanvas: () => canvas,
    on: (type: string, run: () => void) => (on[type] = run),
    off: (type: string) => delete on[type]
  }
  const stop = hoverCursor(map as unknown as MapLibreMap, (p) => (p.x < 10 ? 'pointer' : ''))
  const move = (x: number, buttons = 0) =>
    on.mousemove({ point: { x, y: 0 }, originalEvent: { buttons } })
  move(5)
  expect(canvas.style.cursor).toBe('pointer')
  move(50)
  expect(canvas.style.cursor).toBe('')
  move(5)
  on.dragstart()
  move(5, 1)
  expect(canvas.style.cursor).toBe('')
  stop()
  expect(Object.keys(on)).toEqual([])
  vi.unstubAllGlobals()
})
