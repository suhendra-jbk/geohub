// @vitest-environment happy-dom
// What the form made from a dataset schema does. It is the form of every officer without a form
// of their own, so this must not change.
import { File as DiskFile } from 'node:buffer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  db,
  type CachedFeature,
  type DatasetMeta,
  type PendingBlob,
  type QueuedOp
} from '../../field/db'
import type { Draft } from '../../field/forms'
import { button, click, control, draw, erase, pick, settle, type } from '../../test/dom'
import { FeatureForm, draftOf } from './FeatureForm'

const dataset = (over: Partial<DatasetMeta> = {}): DatasetMeta => ({
  id: 'ds',
  title: 'Hidran',
  geometryType: 'none',
  fields: null,
  canWrite: true,
  cursor: 0,
  downloadedAt: '',
  schema: [
    { name: 'nama', alias: 'Nama', dataType: 'text', nullable: false, description: 'Nama aset' },
    { name: 'jumlah', alias: 'Jumlah', dataType: 'integer', defaultValue: 2 },
    {
      name: 'tekanan',
      alias: 'Tekanan',
      dataType: 'decimal',
      domain: { type: 'range', min: 0, max: 10 }
    },
    { name: 'aktif', alias: 'Aktif', dataType: 'boolean' },
    { name: 'tgl', alias: 'Tanggal', dataType: 'date' },
    {
      name: 'kondisi',
      alias: 'Kondisi',
      dataType: 'text',
      domain: {
        type: 'coded',
        values: [
          { code: 'b', label: 'Baik' },
          { code: 'r', label: 'Rusak' }
        ]
      }
    },
    {
      name: 'kelas',
      alias: 'Kelas',
      dataType: 'integer',
      domain: {
        type: 'coded',
        values: [1, 2, 3, 4, 5, 6].map((code) => ({ code, label: `Kelas ${code}` }))
      }
    },
    { name: 'induk', alias: 'Induk', dataType: 'text', relation: 'rel', nullable: false },
    { name: '_sistem', alias: 'Sistem', dataType: 'text', nullable: false }
  ],
  ...over
})
const fresh: Draft = { id: null, geometry: null, props: { induk: 'p1' } }
const stored: CachedFeature = {
  key: 'ds:f1',
  assetId: 'ds',
  id: 'f1',
  version: 3,
  dirty: false,
  feature: {
    type: 'Feature',
    id: 'f1',
    geometry: null as unknown as GeoJSON.Geometry,
    properties: { nama: 'H1', kondisi: 'b', tekanan: 4, lama: 'x' }
  }
}
const onSaved = vi.fn()
const onClose = vi.fn()
const open = (d = dataset(), draft = fresh, features: CachedFeature[] = []) =>
  draw(
    <FeatureForm
      dataset={d}
      features={features}
      draft={draft}
      onClose={onClose}
      onSaved={onSaved}
    />
  )
const labels = () =>
  Array.from(document.querySelectorAll('.field-form > label > span, .field-form legend')).map(
    (e) => e.textContent
  )
const note = () => document.querySelector('.field-note.err')?.textContent
const save = async () => {
  await click(button('Simpan'))
  await settle()
}
const sent = async () =>
  (await db.all<QueuedOp & { op: 'upsert' }>('queue')).map((q) => q.properties)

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
  onSaved.mockReset()
  onClose.mockReset()
  Element.prototype.scrollIntoView = () => {}
})
afterEach(erase)

it('asks for every attribute in the order of the schema, but not for keys and system fields', async () => {
  await open()
  expect(labels()).toEqual(['Nama *', 'Jumlah', 'Tekanan', 'Aktif', 'Tanggal', 'Kondisi', 'Kelas'])
  expect(control('Nama').tagName).toBe('TEXTAREA')
  expect(control('Jumlah')).toMatchObject({ type: 'number', value: '2' })
  expect(control('Tekanan')).toMatchObject({ type: 'number', step: 'any', min: '0', max: '10' })
  expect(control('Aktif')).toMatchObject({ type: 'checkbox', checked: false })
  expect(control('Tanggal')).toMatchObject({ type: 'date' })
  // Few and short choices are buttons, others a list.
  expect(control('Kondisi').querySelectorAll('input[type=radio]')).toHaveLength(2)
  expect(control('Kelas').tagName).toBe('SELECT')
  expect(document.body.textContent).toContain('Nama aset')
})

it('sends a new record with its defaults, its key and values of the right type', async () => {
  await open()
  await type(control('Nama'), 'H9')
  await type(control('Tekanan'), '2.5')
  await click(control('Aktif'))
  await type(control('Tanggal'), '2026-12-28')
  await click(control('Kondisi').querySelectorAll('input')[1])
  await type(control('Kelas'), '3')
  await save()
  expect(onSaved).toHaveBeenCalledOnce()
  expect(await sent()).toEqual([
    {
      nama: 'H9',
      jumlah: 2,
      tekanan: 2.5,
      aktif: true,
      tgl: '2026-12-28',
      kondisi: 'r',
      kelas: 3,
      induk: 'p1',
      _collected_at: expect.any(String)
    }
  ])
})

it('says what is missing and what is out of range, and saves nothing', async () => {
  await open()
  await type(control('Tekanan'), '11')
  await save()
  expect(note()).toBe('Wajib diisi: Nama')
  expect(control('Nama').getAttribute('aria-invalid')).toBe('true')
  await type(control('Nama'), 'H9')
  expect(note()).toBeUndefined()
  await save()
  expect(note()).toBe('Di luar rentang: Tekanan')
  expect(await sent()).toEqual([])
  expect(onSaved).not.toHaveBeenCalled()
})

it('sends only what changed on an existing record', async () => {
  await db.put('features', stored)
  await open(dataset(), draftOf(stored), [stored])
  expect(control('Jumlah')).toMatchObject({ value: '' }) // no defaults here
  // Tapping the chosen one takes the choice back.
  await click(control('Kondisi').querySelectorAll('input')[0])
  await type(control('Tekanan'), '5')
  await save()
  expect(await sent()).toEqual([{ kondisi: null, tekanan: 5 }])
  expect(onSaved).toHaveBeenCalledWith('f1')
})

it('sends nothing when nothing changed', async () => {
  await db.put('features', stored)
  await open(dataset(), draftOf(stored), [stored])
  await save()
  expect(await sent()).toEqual([])
  expect(onSaved).toHaveBeenCalledWith('f1')
})

it('leaves an empty number empty', async () => {
  const empty = structuredClone(stored)
  empty.feature.properties = { nama: 'H1', jumlah: null, kelas: 3 }
  await db.put('features', empty)
  await open(dataset(), draftOf(empty), [empty])
  await type(control('Kelas'), '')
  await save()
  expect(await sent()).toEqual([{ kelas: null }])
})

it('leaves out fields that a policy hides, also when they are required', async () => {
  await open(dataset({ fields: ['jumlah'] }))
  expect(labels()).toEqual(['Jumlah'])
  await save()
  expect(await sent()).toEqual([{ jumlah: 2, induk: 'p1', _collected_at: expect.any(String) }])
})

it('without a schema asks for the attributes of the records on the device', async () => {
  await open(dataset({ schema: [] }), draftOf(stored), [stored])
  expect(labels()).toEqual(['nama', 'kondisi', 'tekanan', 'lama'])
  expect(control('lama')).toMatchObject({ value: 'x' })
})

it('attaches photos to the saved record', async () => {
  await open()
  await type(control('Nama'), 'H9')
  await pick(document.querySelector('input[type=file]')!, [
    new DiskFile(['x'], 'foto.jpg', { type: 'application/pdf' }) as unknown as File
  ])
  await save()
  expect(await db.all<PendingBlob>('blobs')).toMatchObject([
    { assetId: 'ds', featureId: onSaved.mock.calls[0][0], filename: 'foto.jpg' }
  ])
})

it('only shows the values to people who cannot edit', async () => {
  await open(dataset({ canWrite: false }), draftOf(stored), [stored])
  expect(control('Nama')).toMatchObject({ disabled: true, value: 'H1' })
  expect(control('Kondisi')).toMatchObject({ disabled: true })
  expect(Array.from(document.querySelectorAll('button')).map((b) => b.textContent)).not.toContain(
    'Simpan'
  )
  expect(document.querySelector('input[type=file]')).toBeNull()
})
