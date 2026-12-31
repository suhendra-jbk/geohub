import type { LayerDensity, LayerItem } from '../../types/map'
import {
  DEFAULT_HEAT_RAMP,
  DEFAULT_RADIUS,
  densityOf,
  heatColors,
  POINTS_FROM
} from '../../lib/density'
import { layerFields, RAMPS } from '../../lib/layerView'
import { tx } from '../../i18n'
import {
  FieldSelect,
  PalettePicker,
  Range,
  rampBackground,
  Row,
  Section,
  Seg,
  Toggle
} from './controls'

type Mode = 'single' | LayerDensity['mode']

/** How points that lie close together are drawn. */
export function DensitySection({
  layer,
  onChange
}: {
  layer: LayerItem
  onChange: (p: Partial<LayerItem>) => void
}) {
  const d = densityOf(layer)
  const set = (p: Partial<LayerDensity>) => d && onChange({ density: { ...d, ...p } })
  return (
    <Section title={tx('Titik yang berdekatan', 'Points close together')}>
      <Seg<Mode>
        value={d?.mode ?? 'single'}
        options={[
          { value: 'single', label: tx('Titik satuan', 'Each point') },
          { value: 'cluster', label: tx('Kelompok', 'Clusters') },
          { value: 'heat', label: tx('Kepadatan', 'Heat map') }
        ]}
        // A radius that suits one of the two does not suit the other.
        onChange={(mode) => onChange({ density: mode === 'single' ? undefined : { mode } })}
      />
      {d && (
        <Row
          label={
            d.mode === 'cluster'
              ? tx('Jarak pengelompokan', 'Distance to group')
              : tx('Radius pengaruh', 'Radius of a point')
          }
        >
          <Range
            value={d.radius ?? DEFAULT_RADIUS[d.mode]}
            min={d.mode === 'cluster' ? 20 : 5}
            max={100}
            step={5}
            unit=" px"
            onChange={(radius) => set({ radius })}
          />
        </Row>
      )}
      {d?.mode === 'heat' && (
        <>
          <Row label={tx('Bobot', 'Weight')}>
            <FieldSelect
              fields={layerFields(layer)}
              types={['number']}
              value={d.field}
              onChange={(field) => set({ field: field || undefined })}
              placeholder={tx('Semua titik sama', 'All points the same')}
            />
          </Row>
          <Row label={tx('Gradasi warna', 'Color ramp')} group>
            <div className="lp-ramp-pick">
              <PalettePicker
                label={tx('Gradasi warna', 'Color ramp')}
                value={d.ramp ?? DEFAULT_HEAT_RAMP}
                onChange={(ramp) => set({ ramp })}
                options={Object.entries(RAMPS).map(([id, p]) => ({
                  id,
                  name: p.name,
                  background: rampBackground(heatColors({ ...d, ramp: id }))
                }))}
              />
              <Toggle
                checked={!!d.reverse}
                onChange={(reverse) => set({ reverse })}
                label={tx('Balik', 'Reverse')}
              />
            </div>
          </Row>
        </>
      )}
      {d && (
        <p className="lp-hint block">
          {d.mode === 'cluster'
            ? tx(
                'Klik sebuah kelompok untuk memperbesarnya. Mulai zoom {z} setiap titik tampil sendiri.',
                'Click a cluster to zoom in on it. From zoom {z} on every point is on its own.',
                { z: POINTS_FROM.cluster }
              )
            : tx(
                'Mulai zoom {z} peta kepadatan berganti menjadi titik. Titik tanpa nilai bobot tidak dihitung.',
                'From zoom {z} on the heat map gives way to the points. Points without a weight do not count.',
                { z: POINTS_FROM.heat }
              )}
        </p>
      )}
    </Section>
  )
}
