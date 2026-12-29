// Undo and redo for the editors (App Builder, Form Builder).
import { useCallback, useRef, useState } from 'react'

export function useHistory<T>(initial: T | null) {
  const [state, setState] = useState<{
    past: T[]
    now: T | null
    future: T[]
  }>({ past: [], now: initial, future: [] })
  const lastMerge = useRef(0)
  // push: new undo step; merge: rapid edits (typing) coalesce into one step;
  // replace: follow-up changes (grid compaction) amend the current step.
  const set = useCallback(
    (fn: (c: T) => T, mode: boolean | 'push' | 'merge' | 'replace' = 'push') => {
      const merge = mode === true || mode === 'merge'
      const t = Date.now()
      const coalesce = mode === 'replace' || (merge && t - lastMerge.current < 1000)
      lastMerge.current = merge ? t : 0
      setState((s) => {
        if (!s.now) return s
        const next = fn(s.now)
        if (next === s.now) return s
        return { past: coalesce ? s.past : [...s.past.slice(-60), s.now], now: next, future: [] }
      })
    },
    []
  )
  return {
    now: state.now,
    set,
    reset: (c: T) => setState({ past: [], now: c, future: [] }),
    undo: () =>
      setState((s) =>
        s.past.length && s.now
          ? {
              past: s.past.slice(0, -1),
              now: s.past[s.past.length - 1],
              future: [s.now, ...s.future]
            }
          : s
      ),
    redo: () =>
      setState((s) =>
        s.future.length && s.now
          ? { past: [...s.past, s.now], now: s.future[0], future: s.future.slice(1) }
          : s
      ),
    canUndo: state.past.length > 0,
    canRedo: state.future.length > 0
  }
}
