import { beforeEach, expect, it, vi } from 'vitest'
import type { PortalAsset } from '../../types/portal'
import * as assets from './assets'
import { checkAccess, editableCollections, removeTarget, withParents } from './fieldDeployments'
import * as relations from './relations'

vi.mock('./assets')
vi.mock('./relations')

const asset = (id: string, over: Partial<PortalAsset> = {}) =>
  ({ id, title: id, access: 'private', permission: 'manage', config: {}, ...over }) as PortalAsset
const items: Record<string, PortalAsset> = {}
const collection = asset('C', {
  type: 'field',
  config: {
    version: 1,
    targets: [{ datasetId: 'laporan' }, { datasetId: 'aset' }],
    formBindings: { laporan: 'F', aset: 'G' }
  }
})
const share = {
  principal_type: 'team' as const,
  principal_id: 't',
  principal_name: 'Tim',
  permission: 'view' as const,
  expires_at: null,
  created_at: ''
}

beforeEach(() => {
  for (const id of ['laporan', 'aset', 'inspeksi', 'F', 'G']) items[id] = asset(id)
  items.C = collection
  vi.mocked(assets.fetchAsset).mockImplementation(async (id) => items[id])
  vi.mocked(assets.listShares).mockImplementation(async (id) => (id === 'C' ? [share] : []))
  vi.mocked(assets.listPolicies).mockResolvedValue([])
  vi.mocked(assets.updateAsset).mockImplementation(async (id, p) => asset(id, p as never))
  vi.mocked(relations.listRelations).mockImplementation(async (id) => {
    const r = { id: 'r', name: 'Inspeksi', child_key: 'aset_id' }
    if (id === 'aset')
      return [{ ...r, role: 'parent', other: { id: 'inspeksi', title: '', geometry_type: null } }]
    if (id === 'inspeksi')
      return [{ ...r, role: 'child', other: { id: 'aset', title: '', geometry_type: 'Point' } }]
    return []
  })
})

it('asks for edit on the datasets and their tables, and view on the forms, without a map', async () => {
  const { missing } = await checkAccess(collection)
  expect(missing.map((m) => `${m.assetId}:${m.need}`)).toEqual([
    'laporan:edit',
    'aset:edit',
    'inspeksi:edit',
    'F:view',
    'G:view'
  ])
})

it('offers the collections without a map that the user can change', async () => {
  const listed = (id: string, config: object) =>
    asset(id, { permission: undefined, config } as never)
  items.D = asset('D', { ...collection, id: 'D', permission: 'view' })
  vi.mocked(assets.searchAssets).mockResolvedValue({
    items: [
      listed('C', collection.config!),
      listed('D', collection.config!),
      listed('M', { mapId: 'm' })
    ],
    total: 3
  } as never)
  expect((await editableCollections()).map((a) => a.id)).toEqual(['C'])
})

it('takes a dataset out together with its form', async () => {
  await removeTarget('C', 'laporan')
  expect(assets.updateAsset).toHaveBeenCalledWith('C', {
    config: { version: 1, targets: [{ datasetId: 'aset' }], formBindings: { aset: 'G' } }
  })
})

it('brings the parent along only when a table cannot do without', async () => {
  const schema = (nullable: boolean) => ({ schema: [{ name: 'aset_id', nullable }] })
  items.inspeksi = asset('inspeksi', { config: schema(true) })
  expect(await withParents('inspeksi')).toEqual(['inspeksi'])
  items.inspeksi = asset('inspeksi', { config: schema(false) })
  expect(await withParents('inspeksi')).toEqual(['aset', 'inspeksi'])
})
