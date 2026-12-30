// @vitest-environment happy-dom
import { MemoryRouter } from 'react-router-dom'
import { afterEach, expect, it, vi } from 'vitest'
import type { PortalAsset } from '../../types/portal'
import { button, click, draw, erase, settle } from '../../test/dom'
import { IntegrationPanel } from './IntegrationPanel'

const { createIntegrationKey, searchAssets } = vi.hoisted(() => ({
  createIntegrationKey: vi.fn(() => Promise.resolve({ key: 'ghk_new' })),
  searchAssets: vi.fn()
}))
vi.mock('../../services/api', async (original) => ({
  ...(await original<object>()),
  createIntegrationKey,
  searchAssets
}))

afterEach(erase)

const show = (access: string, canCreateKey = false) =>
  draw(
    <MemoryRouter>
      <IntegrationPanel
        asset={{ id: 'abc', title: 'Jalan', type: 'dataset', access } as PortalAsset}
        canCreateKey={canCreateKey}
      />
    </MemoryRouter>
  )

it('explains the API key only when the dataset needs one', async () => {
  const closed = (await show('org')).textContent!
  expect(closed).toContain('perlu API key')
  expect(closed).toContain('curl -H "Authorization: Bearer API_KEY" "')
  expect(closed).toContain('key integrasi sebagai kata sandi')

  const open = (await show('public')).textContent!
  expect(open).toContain('tanpa API key')
  expect(open).toContain('curl "')
  expect(open).not.toContain('Bearer')
})

it('copies the address of each API', async () => {
  const writeText = vi.fn(() => Promise.resolve())
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
  const page = await show('org')
  await click(page.querySelector('[title="Salin URL OGC API Features"]')!)
  await click(page.querySelector('[title="Salin URL WFS"]')!)
  expect(writeText.mock.calls).toEqual([
    [`${window.location.origin}/ogc/collections/abc`],
    [`${window.location.origin}/ogc/wfs/abc`]
  ])
})

it('makes a key for this dataset and the ones that are added', async () => {
  searchAssets.mockResolvedValue({
    items: [
      { id: 'abc', title: 'Jalan' },
      { id: 'def', title: 'Sungai' },
      { id: 'tab', title: 'Tabel', config: { kind: 'table' } }
    ]
  })
  expect((await show('org')).textContent).not.toContain('Buat key untuk')
  await show('org', true)
  await click(button('Buat key untuk dataset ini'))
  await settle()
  const rows = Array.from(document.querySelectorAll('.ad-key-datasets label'))
  expect(rows.map((r) => r.textContent)).toEqual(['Jalan', 'Sungai'])
  await click(rows[1].querySelector('input')!)
  await click(button('Buat key'))
  await settle()
  expect(createIntegrationKey).toHaveBeenCalledWith('Jalan', ['abc', 'def'], 90)
  expect(document.body.textContent).toContain('ghk_new')
})
