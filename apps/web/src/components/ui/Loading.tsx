import { tx } from '../../i18n'

// Radii of the rings.
const RINGS = [28, 18.5, 9]

/**
 * The wait for data or a page: rings with a light that runs along them. `label` says what is loading, for screen readers.
 * @param size `page` fills the screen, `block` stands in for a list or panel, `inline` sits in a line of text
 */
export function Loading({
  label = tx('Memuat…', 'Loading…'),
  size = 'block'
}: {
  label?: string
  size?: 'page' | 'block' | 'inline'
}) {
  return (
    <span className={`ui-loading ui-loading-${size}`} role="status">
      <svg viewBox="0 0 64 64" aria-hidden>
        {RINGS.map((r) => (
          <g key={r}>
            <circle cx={32} cy={32} r={r} />
            <circle className="run" cx={32} cy={32} r={r} pathLength={1} />
          </g>
        ))}
      </svg>
      <span className="sr-only">{label}</span>
    </span>
  )
}
