// A saved Map Studio map to look at: the Map widget of App Builder on its own, with a legend and
// the pop-ups of the map. What the reader may not see is left out by the API.
import { useEffect, useMemo, useRef, useState } from 'react'
import { ExternalLink, Layers, X } from 'lucide-react'
import { normalizeConfig } from '../appbuilder/AppView'
import { AppConfigCtx } from '../appbuilder/controls'
import { AppDataProvider, featureId, useAppData, type Feature } from '../appbuilder/data'
import { useLinkedLayers } from '../appbuilder/linkedMap'
import type { AppConfig, WidgetConfig } from '../appbuilder/types'
import { LayersWidget, MapWidget } from '../appbuilder/widgets/map'
import { tx } from '../i18n'
import { PopupBody } from './FeaturePopup'
import '../styles/layer-panel.css'
import '../styles/appbuilder.css'
import '../styles/published-map.css'

function appOf(mapId: string): AppConfig {
  const map: WidgetConfig = {
    id: 'map',
    type: 'map',
    title: '',
    showTitle: false,
    props: { mapId, cooperative: true, tools: { fullscreen: true } }
  }
  return { ...normalizeConfig(null, ''), widgets: { map } }
}

export function PublishedMap({
  mapId,
  legend = true,
  href
}: {
  mapId: string
  legend?: boolean
  /** Where the map opens on its own, in a new tab. */
  href?: string
}) {
  const app = useMemo(() => appOf(mapId), [mapId])
  return (
    <AppConfigCtx.Provider value={app}>
      <AppDataProvider>
        <div className="pm">
          <MapWidget w={app.widgets.map} />
          {legend && <LegendPanel />}
          <Popup mapId={mapId} />
          {href && (
            <a className="pm-link" href={href} target="_blank" rel="noreferrer">
              {tx('Buka peta', 'Open map')} <ExternalLink size={12} strokeWidth={2} />
            </a>
          )}
        </div>
      </AppDataProvider>
    </AppConfigCtx.Provider>
  )
}

function LegendPanel() {
  const box = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  // Open from the start where it leaves most of the map free.
  useEffect(() => setOpen((box.current?.parentElement?.clientWidth ?? 0) >= 640), [])
  return (
    <div ref={box} className="pm-legend">
      {open ? (
        <div className="pm-card">
          <div className="pm-head">
            <span>{tx('Legenda', 'Legend')}</span>
            <button
              type="button"
              className="ab-mini"
              onClick={() => setOpen(false)}
              aria-label={tx('Tutup legenda', 'Close the legend')}
            >
              <X size={15} strokeWidth={1.75} />
            </button>
          </div>
          <LayersWidget />
        </div>
      ) : (
        <button
          type="button"
          className="ab-map-btn"
          onClick={() => setOpen(true)}
          title={tx('Legenda', 'Legend')}
          aria-label={tx('Legenda', 'Legend')}
        >
          <Layers size={16} strokeWidth={1.75} />
        </button>
      )}
    </div>
  )
}

function Popup({ mapId }: { mapId: string }) {
  const { selection, select } = useAppData()
  const layers = useLinkedLayers(mapId)
  const layer = selection && layers.find((l) => l.assetId === selection.source)
  const feature = layer?.data?.features.find((f) => featureId(f as Feature) === selection!.id)
  if (!layer || !feature) return null
  return (
    <div
      className="pm-popup pm-card"
      role="dialog"
      aria-label={tx('Pop-up fitur', 'Feature pop-up')}
    >
      <div className="pm-head">
        <span>{layer.name}</span>
        <button
          type="button"
          className="ab-mini"
          onClick={() => select(null)}
          aria-label={tx('Tutup', 'Close')}
        >
          <X size={15} strokeWidth={1.75} />
        </button>
      </div>
      <PopupBody
        layer={layer}
        props={feature.properties ?? {}}
        coordinates={
          feature.geometry?.type === 'Point'
            ? (feature.geometry.coordinates as [number, number])
            : undefined
        }
      />
    </div>
  )
}
