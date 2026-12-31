import { useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import { confirmDialog } from '../components/dialogs'
import { tx } from '../i18n'

/** What the page that is open does with the back and forward buttons. */
let guard: ((e: PopStateEvent) => void) | null = null
/** The step back to the page, which stays there while it asks, is on its way. */
let returning = false
/** The step that was agreed to is on its way. */
let leaving = false
let asking = false
// Added when the app loads (main.tsx imports this file), so before the router adds its own. Browsers
// call the listeners of `popstate` in the order they were added, also those for the capture phase.
window.addEventListener('popstate', (e) => {
  if (returning) {
    returning = false
    e.stopImmediatePropagation()
  } else if (leaving) leaving = false
  else guard?.(e)
})

/** Runs `go`, which leaves the page. With unsaved work it asks first, and "cancel" stays. */
export async function leave(unsaved: boolean, go: () => void): Promise<void> {
  if (asking) return
  asking = unsaved
  const ok =
    !unsaved ||
    (await confirmDialog({
      title: tx('Perubahan belum disimpan', 'Changes are not saved'),
      message: tx(
        'Kalau halaman ini ditinggalkan atau dimuat ulang, perubahan Anda hilang.',
        'If you leave or reload this page, your changes are lost.'
      ),
      confirmLabel: tx('Lanjut tanpa menyimpan', 'Continue without saving'),
      danger: true
    }))
  asking = false
  if (ok) go()
}

/**
 * Ask before unsaved work is left: by a link, by the browser's back and forward buttons, and by
 * closing or reloading the tab. For the last the browser shows a question of its own, and no other is
 * possible. A button that leaves the page calls `leave` itself.
 */
export function useLeaveGuard(unsaved: boolean): void {
  const navigate = useNavigate()

  useEffect(() => {
    if (!unsaved) return
    /** Where this page is in the history of the tab, as React Router counts it. */
    const here: number = window.history.state?.idx ?? 0

    // The browser has already moved when it tells. Go back before the router hears of it, then ask.
    guard = (e) => {
      const steps = (e.state?.idx ?? here - 1) - here
      if (!steps) return
      e.stopImmediatePropagation()
      returning = true
      window.history.go(-steps)
      void leave(true, () => {
        leaving = true
        window.history.go(steps)
      })
    }

    const onClick = (e: MouseEvent) => {
      if (e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
      const link = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null
      if (!link || (link.target && link.target !== '_self') || link.hasAttribute('download')) return
      const to = new URL(link.href, window.location.href)
      // Another site replaces the page, which the browser asks about.
      if (to.origin !== window.location.origin || to.pathname === window.location.pathname) return
      e.preventDefault()
      e.stopPropagation()
      void leave(true, () => navigate(to.pathname + to.search + to.hash))
    }

    const onUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = ''
    }

    document.addEventListener('click', onClick, true)
    window.addEventListener('beforeunload', onUnload)
    return () => {
      guard = null
      document.removeEventListener('click', onClick, true)
      window.removeEventListener('beforeunload', onUnload)
    }
  }, [unsaved, navigate])
}
