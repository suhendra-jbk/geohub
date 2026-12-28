// Draws a component and uses it the way a person does. For tests with a simulated page.
import type { ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { act } from 'react-dom/test-utils'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root | null = null

export async function draw(element: ReactElement): Promise<HTMLElement> {
  erase()
  const place = document.body.appendChild(document.createElement('div'))
  root = createRoot(place)
  await act(async () => root!.render(element))
  return place
}

export function erase() {
  act(() => root?.unmount())
  root = null
  document.body.innerHTML = ''
}

/** Lets saving to the device, and the drawing after it, finish. */
export const settle = (ms = 20) =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms))
  })

export async function click(el: Element) {
  await act(async () => (el as HTMLElement).click())
}

export async function type(el: Element, value: string) {
  const kind =
    el instanceof HTMLSelectElement
      ? HTMLSelectElement
      : el instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement
        : HTMLInputElement
  await act(async () => {
    // React overrides the setter of the element itself to follow changes.
    Object.getOwnPropertyDescriptor(kind.prototype, 'value')!.set!.call(el, value)
    el.dispatchEvent(
      new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true })
    )
  })
}

export async function pick(input: HTMLInputElement, files: File[]) {
  await act(async () => {
    Object.defineProperty(input, 'files', { value: files, configurable: true })
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })
}

/** The button with this text. */
export function button(text: string): HTMLButtonElement {
  const found = Array.from(document.querySelectorAll('button')).find(
    (b) => b.textContent?.trim() === text
  )
  if (!found) throw new Error(`no button “${text}”`)
  return found
}

/** The input, list or group of buttons with this label, without its mark for required. */
export function control(label: string): HTMLElement {
  const name = (el: Element | null) => el?.textContent?.replace(/ \*$/, '')
  for (const l of Array.from(document.querySelectorAll('.field-form label')))
    if (name(l.querySelector(':scope > span')) === label)
      return l.querySelector('input, select, textarea') as HTMLElement
  for (const g of Array.from(document.querySelectorAll('.field-form fieldset')))
    if (name(g.querySelector('legend')) === label) return g as HTMLElement
  throw new Error(`no field “${label}”`)
}
