import type { PointerEvent } from 'react'
import { compassPoint, sunAngle } from '../../lib/scene3d'
import { tx } from '../../i18n'
import { NumberBox } from '../ui/NumberBox'

/** Clockwise from north, as `compassPoint` counts. */
const COMPASS = [
  () => tx('utara', 'north'),
  () => tx('timur laut', 'north-east'),
  () => tx('timur', 'east'),
  () => tx('tenggara', 'south-east'),
  () => tx('selatan', 'south'),
  () => tx('barat daya', 'south-west'),
  () => tx('barat', 'west'),
  () => tx('barat laut', 'north-west')
]

// In units of the drawing.
const SIZE = 180
const C = SIZE / 2
const RING = 58
const HILL = 32
const STEP = 5
/** The sides of the hill. */
const SIDES = Array.from({ length: 16 }, (_, i) => i * 22.5)
const at = (degrees: number, r: number): [number, number] => {
  const a = (degrees * Math.PI) / 180
  return [C + r * Math.sin(a), C - r * Math.cos(a)]
}

/** Where the sunlight comes from: a sun on a ring around a hill seen from above, with north up. */
export function SunDial({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  const label = tx('Arah sinar matahari', 'Direction of the sunlight')
  const from = tx('dari {d}', 'from the {d}', { d: COMPASS[compassPoint(value)]() })
  const set = (v: number) => {
    const next = (v + 360) % 360
    if (next !== value) onChange(next)
  }
  const point = (e: PointerEvent<SVGSVGElement>) => {
    const box = e.currentTarget.getBoundingClientRect()
    const x = e.clientX - box.left - box.width / 2
    const y = e.clientY - box.top - box.height / 2
    // At the centre a tremble would turn the sun half around.
    if (Math.hypot(x, y) > box.width / 12) set(sunAngle(x, y, STEP))
  }
  const [sunX, sunY] = at(value, RING)
  return (
    <div className="lp-sun">
      <svg
        viewBox={`0 0 ${SIZE} ${SIZE}`}
        role="slider"
        tabIndex={0}
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={359}
        aria-valuenow={value}
        aria-valuetext={`${value}°, ${from}`}
        onPointerDown={(e) => {
          if (e.button !== 0) return
          e.currentTarget.setPointerCapture(e.pointerId)
          point(e)
        }}
        onPointerMove={(e) => e.currentTarget.hasPointerCapture(e.pointerId) && point(e)}
        onKeyDown={(e) => {
          const by = { ArrowRight: STEP, ArrowUp: STEP, ArrowLeft: -STEP, ArrowDown: -STEP }[e.key]
          if (!by) return
          e.preventDefault()
          set(value + by)
        }}
      >
        <circle className="ring" cx={C} cy={C} r={RING} />
        {COMPASS.map((_, i) => {
          const [x1, y1] = at(i * 45, RING - 4)
          const [x2, y2] = at(i * 45, RING + 4)
          return <line key={i} className="tick" x1={x1} y1={y1} x2={x2} y2={y2} />
        })}
        {[tx('U', 'N'), tx('T', 'E'), tx('S', 'S'), tx('B', 'W')].map((t, i) => {
          const [x, y] = at(i * 90, RING + 23)
          return (
            <text key={i} x={x} y={y} aria-hidden>
              {t}
            </text>
          )
        })}
        {SIDES.map((side) => {
          const light = (1 + Math.cos(((side - value) * Math.PI) / 180)) / 2
          const corners = [at(side - 11.5, HILL), at(side + 11.5, HILL), [C, C]]
          return (
            <polygon
              key={side}
              points={corners.join(' ')}
              style={{
                fill: `color-mix(in srgb, var(--sun-lit) ${Math.round(light * 100)}%, var(--sun-shade))`
              }}
            />
          )
        })}
        <g className="rays" transform={`rotate(${value} ${C} ${C})`}>
          {[-9, 0, 9].map((x) => (
            <line key={x} x1={C + x} y1={C - RING + 14} x2={C + x} y2={C - HILL - 5} />
          ))}
        </g>
        <g className="sun" transform={`translate(${sunX} ${sunY})`}>
          <circle className="hit" r={22} />
          {Array.from({ length: 8 }, (_, i) => (
            <line key={i} y1={-10} y2={-14} transform={`rotate(${i * 45})`} />
          ))}
          <circle r={7.5} />
        </g>
      </svg>
      <div>
        <NumberBox label={label} value={value} min={0} max={360} step={1} unit="°" onChange={set} />
        <span>{from}</span>
      </div>
    </div>
  )
}
