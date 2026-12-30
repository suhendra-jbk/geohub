import { lazy, Suspense, useEffect, useState } from 'react'
import { useParams, useSearchParams } from 'react-router-dom'
import { fetchAsset } from '../../services/api'
import type { PortalAsset } from '../../types/portal'
import { AppView, normalizeConfig } from '../../appbuilder/AppView'
import { AppCanvas } from '../../appbuilder/Canvas'
import { AppConfigCtx } from '../../appbuilder/controls'
import { AppDataProvider } from '../../appbuilder/data'
import { Loading } from '../../components/ui/Loading'
import { tx } from '../../i18n'
import '../../styles/appbuilder.css'
import '../../styles/published-map.css'

const PublishedMap = lazy(() =>
  import('../../components/PublishedMap').then((m) => ({ default: m.PublishedMap }))
)

/** `/embed/map/:id` and `/embed/app/:id`: a public map or app inside another site, read as a visitor. */
export function EmbedPage() {
  const { type = '', id = '' } = useParams()
  const [params] = useSearchParams()
  const [asset, setAsset] = useState<PortalAsset | null>(null)
  const [missing, setMissing] = useState(type !== 'map' && type !== 'app')

  useEffect(() => {
    if (type !== 'map' && type !== 'app') return
    let live = true
    fetchAsset(id)
      .then((a) => live && (a.type === type ? setAsset(a) : setMissing(true)))
      .catch(() => live && setMissing(true))
    return () => {
      live = false
    }
  }, [type, id])

  useEffect(() => {
    if (asset) document.title = asset.title
  }, [asset])

  if (missing)
    return (
      <div className="embed-page">
        <p className="embed-message gh-muted">
          {tx(
            'Konten ini tidak ditemukan atau tidak publik.',
            'This content was not found or is not public.'
          )}
        </p>
      </div>
    )
  if (!asset) return <Loading size="page" />
  if (asset.type === 'map')
    return (
      <div className="embed-page">
        <Suspense fallback={<Loading size="page" />}>
          <PublishedMap mapId={id} legend={params.get('legend') !== '0'} href={`/p/${id}`} />
        </Suspense>
      </div>
    )
  const app = normalizeConfig(asset.config, asset.title)
  return (
    <AppConfigCtx.Provider value={app}>
      <AppDataProvider>
        <div className="ab-viewer">
          <AppView app={app}>
            <AppCanvas app={app} mode="view" />
          </AppView>
        </div>
      </AppDataProvider>
    </AppConfigCtx.Provider>
  )
}
