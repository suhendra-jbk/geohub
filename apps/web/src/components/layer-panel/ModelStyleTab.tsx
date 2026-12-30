import type { LayerItem } from '../../types/map'
import { tx } from '../../i18n'
import { Range, Row, Section } from './controls'

/** Style of a 3D model: how high it stands. Its colors are its own. */
export function ModelStyleTab({
  layer,
  onChange
}: {
  layer: LayerItem
  onChange: (p: Partial<LayerItem>) => void
}) {
  const model = layer.model ?? { lowest: 0 }
  return (
    <Section title={tx('Ketinggian', 'Height')}>
      <Row label={tx('Naikkan atau turunkan', 'Raise or lower')}>
        <Range
          value={model.offset ?? 0}
          min={-100}
          max={100}
          step={0.5}
          unit=" m"
          onChange={(offset) => onChange({ model: { ...model, offset } })}
        />
      </Row>
      <p className="lp-hint block">
        {tx(
          'Titik terendah model diletakkan di permukaan tanah peta. Transparansi diatur di daftar layer.',
          'The lowest point of the model is put on the ground of the map. Set transparency in the layer list.'
        )}
      </p>
    </Section>
  )
}
