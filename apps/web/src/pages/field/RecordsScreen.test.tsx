// @vitest-environment happy-dom
// A collection without a map: its records and forms, without MapLibre, and GPS only when asked.
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  db,
  type CachedFeature,
  type DatasetMeta,
  type DeploymentMeta,
  type QueuedOp
} from '../../field/db'
import { dropForm, keepForm, savedForms } from '../../field/forms'
import { button, click, control, draw, erase, settle, type } from '../../test/dom'
import { RecordsScreen } from './RecordsScreen'

const loaded = vi.hoisted(() => ({ map: false }))
vi.mock('../../lib/maplibre', () => {
  loaded.map = true
  return { maplibregl: {} }
})
vi.mock('../../forms/PlaceMap', () => ({ default: () => null }))
vi.mock('./ShapeMap', () => ({
  default: ({ onDone }: { onDone: (g: GeoJSON.Geometry) => void }) => (
    <button
      onClick={() =>
        onDone({
          type: 'LineString',
          coordinates: [
            [107, -6],
            [107.1, -6]
          ]
        })
      }
    >
      jalur
    </button>
  )
}))

const table = (over: Partial<DatasetMeta> = {}): DatasetMeta => ({
  id: 'ds',
  title: 'Laporan',
  geometryType: 'none',
  isTable: true,
  fields: null,
  canWrite: true,
  cursor: 0,
  downloadedAt: '',
  schema: [{ name: 'judul', dataType: 'text' }],
  ...over
})
const row = (id: string, judul: string, over: Partial<CachedFeature> = {}): CachedFeature => ({
  key: `ds:${id}`,
  assetId: 'ds',
  id,
  version: 1,
  dirty: false,
  feature: {
    type: 'Feature',
    id,
    geometry: null as unknown as GeoJSON.Geometry,
    properties: { judul }
  },
  ...over
})
const collection = (over: Partial<DeploymentMeta> = {}): DeploymentMeta => ({
  id: 'A',
  title: 'Koleksi',
  description: '',
  targets: ['ds'],
  mapId: '',
  mapTitle: '',
  config: { layers: [] },
  datasets: { ds: 'ready' },
  status: 'ready',
  downloadedAt: '',
  ...over
})
const say = vi.fn()
const gps = vi.fn()
const open = async (d = collection(), at = '/field/A') => {
  await draw(
    <MemoryRouter initialEntries={[at]}>
      <RecordsScreen deployment={d} unsent={0} issues={0} onChanged={() => {}} onMessage={say} />
    </MemoryRouter>
  )
  await settle()
}
const queued = () => db.all<QueuedOp & { op: 'upsert' }>('queue')
const save = async () => {
  await click(button('Simpan'))
  await settle()
}
const text = () => document.body.textContent

beforeEach(async () => {
  for (const [store, key] of [
    ['datasets', 'id'],
    ['features', 'key'],
    ['queue', 'seq']
  ])
    await db.delMany(
      store,
      (await db.all<Record<string, IDBValidKey>>(store)).map((x) => x[key])
    )
  for (const f of await savedForms()) await dropForm(f.key)
  say.mockReset()
  gps.mockReset()
  loaded.map = false
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: false })
  Object.defineProperty(navigator, 'geolocation', {
    configurable: true,
    value: { getCurrentPosition: gps, watchPosition: gps, clearWatch: () => {} }
  })
  Element.prototype.scrollIntoView = () => {}
})
afterEach(erase)

it('fills in a form without a location: no map and no GPS', async () => {
  await db.put('datasets', table())
  await open()
  expect(text()).toContain('Belum ada catatan')
  await click(button('Isi Laporan'))
  await type(control('judul'), 'Pipa bocor')
  await save()
  const [op] = await queued()
  expect(op).toMatchObject({ geometry: null, properties: { judul: 'Pipa bocor' } })
  expect(say).toHaveBeenCalledWith('Tersimpan di perangkat.', true)
  expect(text()).toContain('Pipa bocor')
  expect(text()).toContain('belum terkirim')
  expect(loaded.map).toBe(false)
  expect(gps).not.toHaveBeenCalled()
})

it('takes the location from GPS only when asked, and needs one', async () => {
  await db.put('datasets', table({ geometryType: 'Point', isTable: false }))
  await open()
  await click(button('Isi Laporan'))
  await save()
  expect(document.querySelector('.field-note.err')?.textContent).toBe('Lokasi belum diatur.')
  expect(gps).not.toHaveBeenCalled()
  gps.mockImplementation((ok) =>
    ok({ coords: { longitude: 107.1, latitude: -6.3, accuracy: 4.26 } })
  )
  await click(button('Pakai GPS'))
  await save()
  expect((await queued())[0]).toMatchObject({
    geometry: { type: 'Point', coordinates: [107.1, -6.3] },
    properties: { _gps_accuracy_m: 4.3 }
  })
})

it('draws a line on a map of its own', async () => {
  await db.put('datasets', table({ geometryType: 'LineString', isTable: false }))
  await open()
  await click(button('Isi Laporan'))
  await click(button('Gambar di peta'))
  await settle()
  await click(button('jalur'))
  await save()
  expect((await queued())[0].geometry).toMatchObject({ type: 'LineString' })
})

it('finds and changes a record, and opens the one from the list of unsent changes', async () => {
  await db.put('datasets', table())
  for (const n of [1, 2, 3, 4, 5, 6]) await db.put('features', row(`f${n}`, `Laporan ${n}`))
  await open()
  await type(document.querySelector('input[type=search]')!, 'laporan 4')
  await settle()
  expect(document.querySelectorAll('.field-card')).toHaveLength(1)
  await click(document.querySelector('.field-card-open')!)
  await type(control('judul'), 'Selesai')
  await save()
  expect(await queued()).toMatchObject([{ id: 'f4', properties: { judul: 'Selesai' } }])
  erase()
  await open(collection(), '/field/A?feature=ds:f2')
  expect(control('judul')).toMatchObject({ value: 'Laporan 2' })
})

it('shows labels and readable times in the list', async () => {
  const schema = [
    {
      name: 'judul',
      domain: { type: 'coded' as const, values: [{ code: 'r', label: 'Rusak' }] }
    },
    { name: 'waktu', dataType: 'text' }
  ]
  await db.put('datasets', table({ schema }))
  const r = row('f1', 'r')
  r.feature.properties!.waktu = '2026-12-28T08:30+07:00'
  await db.put('features', r)
  await open()
  const card = document.querySelector('.field-card')!.textContent
  expect(card).toContain('Rusak')
  expect(card).toContain('Des 2026')
  expect(card).not.toContain('T08:30')
})

it('offers a form that was not saved again', async () => {
  await db.put('datasets', table())
  await keepForm({
    key: 'k',
    deploymentId: 'A',
    layerId: 'ds',
    title: 'Laporan',
    draft: { id: null, geometry: null, props: {} },
    values: { judul: 'Setengah jadi' },
    photos: [],
    storedId: null,
    at: '2026-12-29T01:00:00Z'
  })
  await open()
  await click(button('Lanjutkan'))
  expect(control('judul')).toMatchObject({ value: 'Setengah jadi' })
  await save()
  expect(await savedForms('A')).toEqual([])
})

it('opens its only form at once, unless one was not saved', async () => {
  await db.put('datasets', table())
  await open(collection(), '/field/A?fill=1')
  await type(control('judul'), 'Langsung')
  await save()
  expect(text()).toContain('Catatan (1)')
  expect(document.querySelector('.field-form')).toBeNull()
  erase()
  await keepForm({
    key: 'k',
    deploymentId: 'A',
    layerId: 'ds',
    title: 'Laporan',
    draft: { id: null, geometry: null, props: {} },
    values: { judul: 'Setengah jadi' },
    photos: [],
    storedId: null,
    at: '2026-12-29T01:00:00Z'
  })
  await open(collection(), '/field/A?fill=1')
  expect(document.querySelector('.field-form')).toBeNull()
  expect(text()).toContain('Isian belum disimpan')
  erase()
  await dropForm('k')
  await db.put('datasets', table({ canWrite: false }))
  await open(collection(), '/field/A?fill=1')
  expect(document.querySelector('.field-form')).toBeNull()
})

it('adds nothing where the officer may not, or where the parent is needed', async () => {
  await db.put('datasets', table({ canWrite: false }))
  await db.put('features', row('f1', 'Laporan 1'))
  await open()
  expect(text()).toContain('hanya bisa melihat')
  expect(text()).not.toContain('Isi Laporan')
  await click(document.querySelector('.field-card-open')!)
  expect(text()).not.toContain('Simpan')
  erase()
  const key = { name: 'induk_id', relation: 'r1', nullable: false }
  await db.put('datasets', table({ schema: [key as never] }))
  await open()
  expect(text()).toContain('Buka induknya lebih dulu')
  erase()
  await open(collection({ datasets: { ds: 'no-access' } }))
  expect(text()).toContain('tidak punya akses')
})
