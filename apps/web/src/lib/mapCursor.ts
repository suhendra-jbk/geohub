import type { Map as MapLibreMap, MapMouseEvent } from 'maplibre-gl'

/**
 * Sets the cursor over a map from what a click there does, e.g. `pointer` on a feature that opens.
 * '' leaves it to the map: the hand that drags it. Returns a function that stops this.
 */
export function hoverCursor(
  map: MapLibreMap,
  cursorAt: (point: { x: number; y: number }) => string
): () => void {
  let frame = 0
  const set = (cursor: string) => {
    map.getCanvas().style.cursor = cursor
  }
  const move = (e: MapMouseEvent) => {
    cancelAnimationFrame(frame)
    // While a button is down the map is dragged, or something on it.
    if (!e.originalEvent.buttons) frame = requestAnimationFrame(() => set(cursorAt(e.point)))
  }
  const drag = () => {
    cancelAnimationFrame(frame)
    set('')
  }
  const stop = () => {
    cancelAnimationFrame(frame)
    map.off('mousemove', move)
    map.off('dragstart', drag)
    map.off('remove', stop)
  }
  map.on('mousemove', move)
  map.on('dragstart', drag)
  map.on('remove', stop)
  return stop
}
