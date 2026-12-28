import { LayerLegend, LayerSymbol } from '../../components/LayerLegend'
import type { LayerItem } from '../../types/map'
import { tx } from '../../i18n'
import { FieldSheet } from './FieldSheet'
import type { LayerState } from './useFieldLayers'

const NOTE: Record<Exclude<LayerState, 'ok'>, () => string> = {
  'online-only': () => tx('Hanya tampil saat online', 'Shown only when online'),
  pending: () => tx('Belum diunduh', 'Not downloaded yet'),
  'no-access': () => tx('Anda tidak punya akses ke datanya', 'You have no access to its data'),
  'too-large': () => tx('Terlalu besar untuk offline', 'Too large for offline')
}

/** The layers with what their symbols mean. Visibility is kept on this device, not in the map. */
export function LayersSheet({
  layers,
  state,
  canEdit,
  onToggle,
  onClose
}: {
  layers: LayerItem[]
  state: (l: LayerItem) => LayerState
  canEdit: (l: LayerItem) => boolean
  onToggle: (layerId: string, visible: boolean) => void
  onClose: () => void
}) {
  return (
    <FieldSheet
      title={<strong>{tx('Layer & legenda', 'Layers & legend')}</strong>}
      onClose={onClose}
    >
      {layers.map((l) => {
        const s = state(l)
        return (
          <div key={l.id} className="field-layer-row">
            <label className="check field-layer">
              <LayerSymbol layer={l} />
              <span className="grow">
                {l.name}
                <small className="muted">
                  {s !== 'ok'
                    ? NOTE[s]()
                    : canEdit(l)
                      ? tx('Bisa diedit', 'Editable')
                      : tx('Hanya-baca', 'Read-only')}
                </small>
              </span>
              <input
                type="checkbox"
                className="field-switch"
                checked={l.visible}
                onChange={(e) => onToggle(l.id, e.target.checked)}
              />
            </label>
            {l.visible && <LayerLegend layer={l} compact />}
          </div>
        )
      })}
    </FieldSheet>
  )
}
