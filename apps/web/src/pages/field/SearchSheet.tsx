import { useDeferredValue, useMemo, useState } from 'react'
import { Search } from 'lucide-react'
import { LayerSymbol } from '../../components/LayerLegend'
import { layerFeatures } from '../../lib/layerView'
import type { LayerItem } from '../../types/map'
import { tx } from '../../i18n'
import type { FieldField } from '../../field/db'
import { withLabels } from '../../field/records'
import { hitTitle } from './FeatureSheet'
import { FieldSheet } from './FieldSheet'

const MAX = 50

/** Finds features by any of their values, in the data on this device. */
export function SearchSheet({
  layers,
  schemaOf,
  idOf,
  onPick,
  onClose
}: {
  /** The layers whose features can be opened. */
  layers: LayerItem[]
  schemaOf: (layer: LayerItem) => FieldField[] | undefined
  idOf: (layer: LayerItem, fid: number) => string | undefined
  onPick: (layer: LayerItem, id: string) => void
  onClose: () => void
}) {
  const [text, setText] = useState('')
  const query = useDeferredValue(text.trim().toLowerCase())
  const found = useMemo(() => {
    const list: { layer: LayerItem; fid: number }[] = []
    if (!query) return list
    for (const layer of layers) {
      const schema = schemaOf(layer)
      for (const f of layerFeatures(layer).shown) {
        const hit = Object.entries(withLabels(f.props, schema)).some(
          ([k, v]) => !k.startsWith('_') && v != null && String(v).toLowerCase().includes(query)
        )
        if (hit) list.push({ layer, fid: f.index })
        if (list.length > MAX) return list
      }
    }
    return list
    // The schema comes with the layers.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layers, query])

  return (
    <FieldSheet
      fixed
      title={<strong>{tx('Cari fitur', 'Find a feature')}</strong>}
      onClose={onClose}
    >
      <label className="field-search">
        <Search size={18} strokeWidth={1.75} />
        <input
          type="search"
          autoFocus
          value={text}
          placeholder={tx('Nama atau isi kolom', 'Name or value')}
          aria-label={tx('Cari fitur', 'Find a feature')}
          onChange={(e) => setText(e.target.value)}
        />
      </label>
      {query && !found.length && (
        <p className="muted" role="status">
          {tx('Tidak ada yang cocok.', 'Nothing matches.')}
        </p>
      )}
      <div className="field-picks">
        {found.slice(0, MAX).map(({ layer, fid }) => {
          const id = idOf(layer, fid)
          return (
            id && (
              <button key={layer.id + id} className="field-pick" onClick={() => onPick(layer, id)}>
                <LayerSymbol layer={layer} />
                <span className="grow">
                  {hitTitle(layer, fid)}
                  <small className="muted">{layer.name}</small>
                </span>
              </button>
            )
          )
        })}
      </div>
      {found.length > MAX && (
        <p className="muted small">
          {tx(
            'Hanya {n} pertama yang tampil. Ketik lebih lengkap.',
            'Only the first {n} are shown. Type more.',
            { n: MAX }
          )}
        </p>
      )}
    </FieldSheet>
  )
}
