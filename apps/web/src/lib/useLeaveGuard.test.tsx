// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { BrowserRouter, Link, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useLeaveGuard } from './useLeaveGuard'

const ask = vi.hoisted(() => vi.fn<() => Promise<boolean>>())
vi.mock('../components/dialogs', () => ({ confirmDialog: ask }))
function Studio({ unsaved }: { unsaved: boolean }) {
  useLeaveGuard(unsaved)
  return <Link to="/teams">studio</Link>
}
const pages = (unsaved: boolean) => (
  <BrowserRouter>
    <Routes>
      <Route path="/studio" element={<Studio unsaved={unsaved} />} />
      <Route path="*" element={<Link to="/studio">catalogue</Link>} />
    </Routes>
  </BrowserRouter>
)

let root: Root
let el: HTMLElement
const settle = () => act(() => new Promise((r) => setTimeout(r, 60)))
const click = async () => {
  await act(async () => el.querySelector('a')!.click())
  await settle()
}
const back = async () => {
  await act(async () => window.history.back())
  await settle()
}

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  ask.mockReset()
  window.history.pushState(null, '', '/catalogue')
  el = document.body.appendChild(document.createElement('div'))
  root = createRoot(el)
})
afterEach(() => {
  act(() => root.unmount())
  el.remove()
})

async function open(unsaved: boolean) {
  await act(async () => root.render(pages(unsaved)))
  await click()
  expect(el.textContent).toBe('studio')
}

it('stays after "cancel" on the back button, and asks again the next time', async () => {
  ask.mockResolvedValue(false)
  await open(true)
  await back()
  await back()
  expect(ask).toHaveBeenCalledTimes(2)
  expect([el.textContent, window.location.pathname]).toEqual(['studio', '/studio'])
})

it('goes back once that is confirmed', async () => {
  ask.mockResolvedValue(true)
  await open(true)
  await back()
  expect(ask).toHaveBeenCalledTimes(1)
  expect([el.textContent, window.location.pathname]).toEqual(['catalogue', '/catalogue'])
})

it('asks before a link', async () => {
  ask.mockResolvedValueOnce(false).mockResolvedValueOnce(true)
  await open(true)
  await click()
  expect(window.location.pathname).toBe('/studio')
  await click()
  expect(window.location.pathname).toBe('/teams')
})

it('does not ask when all is saved', async () => {
  await open(false)
  await back()
  expect(ask).not.toHaveBeenCalled()
  expect(window.location.pathname).toBe('/catalogue')
})

it('keeps the back button from the router, so the page is not opened anew', async () => {
  ask.mockResolvedValue(false)
  const heard = vi.fn()
  window.addEventListener('popstate', heard) // where the router is: after the guard
  await open(true)
  await back()
  await back()
  window.removeEventListener('popstate', heard)
  expect(ask).toHaveBeenCalledTimes(2)
  expect(heard).not.toHaveBeenCalled()
})

it('leaves when that is confirmed, also when "unsaved" changed while it asked', async () => {
  let answer = (_: boolean) => {}
  ask.mockImplementation(() => new Promise((r) => (answer = r)))
  await open(true)
  await back()
  await act(async () => root.render(pages(false)))
  await act(async () => root.render(pages(true)))
  await act(async () => answer(true))
  await settle()
  expect(ask).toHaveBeenCalledTimes(1)
  expect([el.textContent, window.location.pathname]).toEqual(['catalogue', '/catalogue'])
})
