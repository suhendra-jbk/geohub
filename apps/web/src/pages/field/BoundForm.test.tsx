// @vitest-environment happy-dom
// A form of the Form Builder, filled in at GeoHub Field.
import { File as DiskFile } from 'node:buffer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  db,
  type CachedFeature,
  type DatasetMeta,
  type DeployedForm,
  type PendingBlob,
  type QueuedOp
} from '../../field/db'
import { savedForms, dropForm, type Draft, type SavedForm } from '../../field/forms'
import type { Question } from '../../forms/model'
import { button, click, control, draw, erase, pick, settle, type } from '../../test/dom'
import { FeatureForm, draftOf } from './FeatureForm'
import { FormPlace } from './useSavedForm'

const text = (id: string, over: Partial<Question> = {}): Question => ({
  id,
  type: 'text',
  label: id,
  column: id,
  ...over
})
const broken = { all: [{ question: 'kondisi', op: 'eq' as const, value: 'r' }] }
const form = (questions: Question[], version = 1): DeployedForm => ({
  id: 'f',
  version,
  title: 'Inspeksi',
  definition: { questions }
})
const inspection = form([
  text('nama', { required: true }),
  text('kondisi', { type: 'choice' }),
  text('rusak', { required: true, showIf: broken }),
  { id: 'foto', type: 'photo', label: 'Foto rusak', required: true, showIf: broken }
])
const dataset = (over: Partial<DatasetMeta> = {}): DatasetMeta => ({
  id: 'ds',
  title: 'Hidran',
  geometryType: 'none',
  fields: null,
  canWrite: true,
  cursor: 0,
  downloadedAt: '',
  schema: [
    { name: 'nama', dataType: 'text' },
    {
      name: 'kondisi',
      dataType: 'text',
      domain: {
        type: 'coded',
        values: [
          { code: 'b', label: 'Baik' },
          { code: 'r', label: 'Rusak' }
        ]
      }
    },
    { name: 'rusak', dataType: 'text', defaultValue: 'belum dicek' },
    { name: 'sumber', dataType: 'text', defaultValue: 'lapangan' },
    { name: 'waktu', dataType: 'date' }
  ],
  ...over
})
const row = (properties: Record<string, unknown>, version: number | null = 3): CachedFeature => ({
  key: 'ds:f1',
  assetId: 'ds',
  id: 'f1',
  version,
  dirty: version === null,
  feature: {
    type: 'Feature',
    id: 'f1',
    geometry: null as unknown as GeoJSON.Geometry,
    properties
  }
})
const fresh: Draft = { id: null, geometry: null, props: {} }
const onSaved = vi.fn()
const open = (
  f: DeployedForm | null | undefined,
  draft: Draft = fresh,
  over: { dataset?: DatasetMeta; resumed?: SavedForm } = {}
) =>
  draw(
    <FormPlace.Provider value={{ deploymentId: 'A', layerId: 'l' }}>
      <FeatureForm
        dataset={over.dataset ?? dataset()}
        features={[]}
        form={f}
        draft={draft}
        resumed={over.resumed}
        onClose={() => {}}
        onSaved={onSaved}
      />
    </FormPlace.Provider>
  )
const choose = (i: number) => click(control('kondisi').querySelectorAll('input')[i])
const note = () => document.querySelector('.field-note.err')?.textContent
const save = async () => {
  await click(button('Simpan'))
  await settle()
}
const sent = async () =>
  (await db.all<QueuedOp & { op: 'upsert' }>('queue')).map((q) => q.properties)
const photo = () =>
  pick(document.querySelector('input[type=file]')!, [
    new DiskFile(['x'], 'foto.pdf', { type: 'application/pdf' }) as unknown as File
  ])

beforeEach(async () => {
  for (const [store, key] of [
    ['features', 'key'],
    ['queue', 'seq'],
    ['blobs', 'id']
  ])
    await db.delMany(
      store,
      (await db.all<Record<string, IDBValidKey>>(store)).map((x) => x[key])
    )
  for (const f of await savedForms()) await dropForm(f.key)
  onSaved.mockReset()
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: false })
  Element.prototype.scrollIntoView = () => {}
})
afterEach(erase)

it('leaves out what does not show, and sends defaults of fields it does not ask for', async () => {
  await open(inspection)
  await type(control('nama'), 'H1')
  await choose(0)
  await save()
  expect(await sent()).toEqual([
    {
      nama: 'H1',
      kondisi: 'b',
      sumber: 'lapangan',
      _collected_at: expect.any(String),
      _form_id: 'f',
      _form_version: 1
    }
  ])
})

it('asks for a required photo and sends it with its question', async () => {
  await open(inspection)
  await type(control('nama'), 'H1')
  await choose(1)
  await save()
  expect(note()).toBe('Wajib diisi: Foto rusak')
  await photo()
  await save()
  expect((await sent())[0]).toMatchObject({ kondisi: 'r', rusak: 'belum dicek' })
  expect(await db.all<PendingBlob>('blobs')).toMatchObject([
    { question: 'foto', filename: 'foto.pdf', featureId: onSaved.mock.calls[0][0] }
  ])
})

it('does not send a photo of a question that is hidden again, but remembers it', async () => {
  await open(inspection)
  await type(control('nama'), 'H1')
  await choose(1)
  await photo()
  await choose(0)
  await choose(1)
  expect(document.querySelectorAll('.field-photo')).toHaveLength(1)
  await choose(0)
  await save()
  expect(await db.all('blobs')).toEqual([])
})

it('clears an answer that no longer applies, not one that was hidden from the start', async () => {
  const had = row({ nama: 'H1', kondisi: 'r', rusak: 'pipa', sumber: 'kantor' })
  await db.put('features', had)
  await open(inspection, draftOf(had))
  await choose(0)
  await save()
  expect(await sent()).toEqual([{ kondisi: 'b', rusak: null, _form_id: 'f', _form_version: 1 }])

  const odd = { ...row({ nama: 'H2', kondisi: 'b', rusak: 'lama' }), id: 'f2', key: 'ds:f2' }
  await db.put('features', odd)
  await open(inspection, draftOf(odd))
  await type(control('nama'), 'H2b')
  await save()
  expect((await sent())[1]).toEqual({ nama: 'H2b', _form_id: 'f', _form_version: 1 })
})

it('sends nothing when an existing record did not change', async () => {
  const had = row({ nama: 'H1', kondisi: 'b' })
  await db.put('features', had)
  await open(inspection, draftOf(had))
  await save()
  expect(await sent()).toEqual([])
})

it('does not stop a save over a photo it cannot check offline', async () => {
  const had = row({ nama: 'H1', kondisi: 'r', rusak: 'pipa' })
  await db.put('features', had)
  await open(inspection, draftOf(had))
  await settle()
  expect(document.body.textContent).toContain('tidak bisa diperiksa')
  await type(control('nama'), 'H1b')
  await save()
  expect(note()).toBeUndefined()
  expect(await sent()).toHaveLength(1)
})

it('knows the photos of a record that was never sent', async () => {
  const had = row({ nama: 'H1', kondisi: 'r', rusak: 'pipa' }, null)
  await db.put('features', had)
  await open(inspection, draftOf(had))
  await settle()
  await type(control('nama'), 'H1b')
  await save()
  expect(note()).toBe('Wajib diisi: Foto rusak')
  await db.put('blobs', { id: 'b1', assetId: 'ds', featureId: 'f1', question: 'foto' })
  await open(inspection, draftOf(had))
  await settle()
  expect(document.body.textContent).toContain('1 file sudah tersimpan')
})

it('gives a copied record a date of its own', async () => {
  const f = form([text('nama'), text('waktu', { type: 'date', autofill: 'today' })])
  await open(f, { ...fresh, props: { nama: 'H1', waktu: '2020-01-01' } })
  await save()
  const [props] = await sent()
  expect(props.nama).toBe('H1')
  expect(props.waktu).not.toBe('2020-01-01')
})

it('skips questions whose field is gone or hidden by a policy', async () => {
  await open(form([text('nama'), text('hilang', { required: true }), text('kondisi')]), fresh, {
    dataset: dataset({ fields: ['nama'] })
  })
  expect(document.querySelectorAll('.field-form > label')).toHaveLength(1)
  await type(control('nama'), 'H1')
  await save()
  expect(onSaved).toHaveBeenCalledOnce()
})

it('continues an unsaved form with the version it was started with', async () => {
  await open(inspection)
  await type(control('nama'), 'H1')
  await choose(1)
  await photo()
  await settle(500)
  erase()
  await settle()
  const [kept] = await savedForms('A')
  expect(kept.form?.version).toBe(1)
  await open(form([text('nama')], 2), kept.draft, { resumed: kept })
  expect(control('nama')).toMatchObject({ value: 'H1' })
  await save()
  expect((await sent())[0]).toMatchObject({ kondisi: 'r', _form_version: 1 })
  expect(await db.all('blobs')).toHaveLength(1)
})

it('continues a form that was kept before there were forms with the generated one', async () => {
  const kept: SavedForm = {
    key: 'k',
    deploymentId: 'A',
    layerId: 'l',
    title: 'Hidran',
    draft: fresh,
    values: { nama: 'H1' },
    photos: [],
    storedId: null,
    at: ''
  }
  await open(inspection, fresh, { resumed: kept })
  await save()
  expect((await sent())[0]).toEqual({ nama: 'H1', _collected_at: expect.any(String) })
})

it('says so when the form cannot be read', async () => {
  await open(null)
  expect(document.body.textContent).toContain('form bawaan yang dipakai')
  expect(control('sumber')).toBeTruthy()
})
