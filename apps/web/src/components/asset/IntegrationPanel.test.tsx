// @vitest-environment happy-dom
import { MemoryRouter } from 'react-router-dom'
import { afterEach, expect, it, vi } from 'vitest'
import type { PortalAsset } from '../../types/portal'
import { click, draw, erase } from '../../test/dom'
import { IntegrationPanel } from './IntegrationPanel'

afterEach(erase)

const show = (access: string) =>
  draw(
    <MemoryRouter>
      <IntegrationPanel asset={{ id: 'abc', type: 'dataset', access } as PortalAsset} />
    </MemoryRouter>
  )

it('explains the API key only when the dataset needs one', async () => {
  const closed = (await show('org')).textContent!
  expect(closed).toContain('perlu API key')
  expect(closed).toContain('curl -H "Authorization: Bearer API_KEY" "')
  expect(closed).toContain('API key hanya-baca sebagai kata sandi')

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
