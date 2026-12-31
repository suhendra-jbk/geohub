import { useEffect, useRef } from 'react'
import { useNavigate } from 'react-router-dom'

/**
 * Ask before unsaved work is left: by a link, by the browser's back and forward buttons, and by
 * closing or reloading the tab. For the last the browser shows a question of its own.
 */
export function useLeaveGuard(unsaved: boolean, ask: () => Promise<boolean>): void {
  const navigate = useNavigate()
  const askRef = useRef(ask)
  askRef.current = ask

  useEffect(() => {
    if (!unsaved) return
    /** Where this page is in the history of the tab, as React Router counts it. */
    const here: number = window.history.state?.idx ?? 0
    let asking = false
    let returning = false
    let leaving = false

    const leave = async (go: () => void) => {
      if (asking) return
      asking = true
      const ok = await askRef.current()
      asking = false
      if (!ok) return
      leaving = true
      go()
    }

    // The browser has already moved when it tells. Go back before the router hears of it, then ask.
    const onPop = (e: PopStateEvent) => {
      if (leaving) return
      if (returning) {
        returning = false
        e.stopImmediatePropagation()
        return
      }
      const steps = (e.state?.idx ?? here - 1) - here
      if (!steps) return
      e.stopImmediatePropagation()
      returning = true
      window.history.go(-steps)
      void leave(() => window.history.go(steps))
    }

    const onClick = (e: MouseEvent) => {
      if (leaving || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
      const link = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null
      if (!link || (link.target && link.target !== '_self') || link.hasAttribute('download')) return
      const to = new URL(link.href, window.location.href)
      // Another site replaces the page, which the browser asks about.
      if (to.origin !== window.location.origin || to.pathname === window.location.pathname) return
      e.preventDefault()
      e.stopPropagation()
      void leave(() => navigate(to.pathname + to.search + to.hash))
    }

    const onUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = ''
    }

    window.addEventListener('popstate', onPop, true)
    document.addEventListener('click', onClick, true)
    window.addEventListener('beforeunload', onUnload)
    return () => {
      window.removeEventListener('popstate', onPop, true)
      document.removeEventListener('click', onClick, true)
      window.removeEventListener('beforeunload', onUnload)
    }
  }, [unsaved, navigate])
}
