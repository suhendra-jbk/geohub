import { useEffect, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { fetchAsset } from '../../services/api'
import type { AnalysisRecord } from '../../services/api/analysis'
import { tx } from '../../i18n'

/** How an analysis made this dataset. The names of its sources come from the sources themselves,
 *  so nobody learns the name of a dataset they cannot open. */
export function AnalysisSource({ record }: { record: AnalysisRecord }) {
  const s = record.settings
  const source = (id: string) => <SourceLink key={id} id={id} />
  const body: ReactNode =
    s.tool === 'buffer' ? (
      <>
        Buffer {s.distance_m} m {tx('dari', 'of')} {source(s.input)}
        {s.dissolve && tx(', digabung', ', merged')}
      </>
    ) : (
      <>
        {tx('Ringkasan', 'Summary of')} {source(s.features)} {tx('per', 'by')} {source(s.areas)}
      </>
    )
  return <span>{body}</span>
}

function SourceLink({ id }: { id: string }) {
  /** Undefined while loading, null when it cannot be opened. */
  const [title, setTitle] = useState<string | null>()
  useEffect(() => {
    let alive = true
    fetchAsset(id)
      .then((a) => alive && setTitle(a.title))
      .catch(() => alive && setTitle(null))
    return () => {
      alive = false
    }
  }, [id])
  if (title === undefined) return <>…</>
  if (title === null)
    return <em>{tx('dataset yang tidak dapat Anda buka', 'a dataset you cannot open')}</em>
  return <Link to={`/catalogue/item/${id}`}>{title}</Link>
}
