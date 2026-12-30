// @vitest-environment happy-dom
import { useState } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { button, click, draw, erase, settle } from '../test/dom'
import { LocationField, type Place } from './LocationField'

// Stands for a tap on the map, which needs WebGL.
vi.mock('./PlaceMap', () => ({
  default: ({ onChange, onFar }: { onChange: (p: Place) => void; onFar: () => void }) => (
    <>
      <button onClick={onFar}>jauh</button>
      <button
        onClick={() =>
          onChange({ geometry: { type: 'Point', coordinates: [107, -6] }, accuracy: null })
        }
      >
        peta
      </button>
    </>
  )
}))
afterEach(() => {
  erase()
  vi.unstubAllGlobals()
})

type Ok = (p: { coords: { longitude: number; latitude: number; accuracy: number } }) => void
type Bad = (e: { code: number; PERMISSION_DENIED: number }) => void
let answer: { ok: Ok; bad: Bad }
const last = vi.fn()
function Form() {
  const [value, setValue] = useState<Place>()
  last(value)
  return <LocationField value={value} onChange={setValue} />
}
const start = async () => {
  Object.defineProperty(navigator, 'geolocation', {
    configurable: true,
    value: { getCurrentPosition: (ok: Ok, bad: Bad) => (answer = { ok, bad }) }
  })
  await draw(<Form />)
  await settle()
}
const status = () => document.querySelector('[role=status]')!.textContent
const fix = { coords: { longitude: 107.15, latitude: -6.3, accuracy: 4.4 } }

it('takes the position from GPS, with its accuracy', async () => {
  await start()
  await click(button('Pakai GPS'))
  expect(status()).toBe('Mencari GPS…')
  answer.ok(fix)
  await settle()
  expect(status()).toBe('-6.300000, 107.150000 (±4 m)')
  expect(last).toHaveBeenLastCalledWith({
    geometry: { type: 'Point', coordinates: [107.15, -6.3] },
    accuracy: 4.4
  })
})

it('a late GPS position does not move a pin placed by hand', async () => {
  await start()
  await click(button('Pakai GPS'))
  await click(button('peta'))
  answer.ok(fix)
  await settle()
  expect(status()).toBe('-6.000000, 107.000000')
})

it('a tap too far out places no pin, and says why', async () => {
  await start()
  await click(button('jauh'))
  expect(status()).toContain('Peta diperbesar')
  expect(last).toHaveBeenLastCalledWith(undefined)
  await click(button('peta'))
  expect(status()).toBe('-6.000000, 107.000000')
})

it('says so when GPS is not allowed', async () => {
  await start()
  await click(button('Pakai GPS'))
  answer.bad({ code: 1, PERMISSION_DENIED: 1 })
  await settle()
  expect(status()).toContain('Izin lokasi ditolak')
  expect(button('Pakai GPS').disabled).toBe(false)
})
