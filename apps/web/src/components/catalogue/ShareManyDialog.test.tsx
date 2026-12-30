// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import type { PortalAsset } from '../../types/portal'
import { button, click, draw, erase, settle, type } from '../../test/dom'

const api = vi.hoisted(() => ({
  fetchMembers: vi.fn(async () => []),
  fetchTeams: vi.fn(async () => [{ id: 't1', name: 'Survei' }]),
  listShares: vi.fn(async (id: string) =>
    id === 'a'
      ? [{ principal_type: 'team', principal_id: 't2', principal_name: 'Lama', permission: 'view' }]
      : []
  ),
  updateAsset: vi.fn(async (id: string) => {
    if (id === 'b') throw new Error('ditolak')
  }),
  setAccessWithRelated: vi.fn(async () => ({})),
  putShare: vi.fn(async () => ({})),
  putShareWithRelated: vi.fn(async () => ({})),
  deleteShare: vi.fn(async () => ({})),
  deleteShareWithRelated: vi.fn(async () => ({}))
}))
vi.mock('../../services/api', () => ({ ...api, ApiError: class extends Error {} }))
vi.mock('../../auth', () => ({
  useAuth: () => ({ user: { id: 'u1', privileges: ['share:org', 'share:public'] } })
}))

const { ShareManyDialog } = await import('./ShareManyDialog')
const asset = (id: string, type: string, access = 'private') =>
  ({ id, type, title: 'Aset ' + id, access }) as unknown as PortalAsset

afterEach(erase)

it('changes nothing before Apply, then every asset, and names the ones that failed', async () => {
  const onDone = vi.fn()
  const onClose = vi.fn()
  const assets = [asset('a', 'map'), asset('b', 'map'), asset('c', 'map', 'org')]
  await draw(<ShareManyDialog assets={assets} onDone={onDone} onClose={onClose} />)
  await settle()
  expect(button('Terapkan').disabled).toBe(true)
  await click(button('Organisasi'))
  await click(button('Cabut'))
  await type(document.querySelector('[aria-label="Penerima"]')!, 't1')
  expect(api.updateAsset).not.toHaveBeenCalled()

  await click(button('Terapkan'))
  await settle()
  // `c` has this access already.
  expect(api.updateAsset.mock.calls.map((x) => x[0])).toEqual(['a', 'b'])
  expect(api.deleteShare.mock.calls).toEqual([['a', 'team', 't2']])
  expect(api.putShare).toHaveBeenCalledTimes(2)
  expect(onDone).toHaveBeenCalledWith([assets[1]], [])
  expect(onClose).not.toHaveBeenCalled()
  expect(document.querySelector('[role="alert"]')!.textContent).toContain('Aset b: ditolak')
})

it('does not offer Public when one of the assets cannot be', async () => {
  await draw(
    <ShareManyDialog
      assets={[asset('a', 'dataset'), asset('f', 'form')]}
      onDone={() => {}}
      onClose={() => {}}
    />
  )
  await settle()
  expect(button('Publik').disabled).toBe(true)
  await click(button('Organisasi'))
  await click(button('Terapkan'))
  await settle()
  expect(api.setAccessWithRelated).toHaveBeenCalledWith('a', 'org')
  expect(api.updateAsset).toHaveBeenLastCalledWith('f', { access: 'org' })
})
