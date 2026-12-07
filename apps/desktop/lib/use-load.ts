'use client'
import { useCallback, useEffect, useRef, useState, type DependencyList } from 'react'
import { useLiveData } from './live-data'

/**
 * Loads a screen's data: runs `load` on mount and whenever `deps` change, and
 * says whether the run for the current `deps` is still going.
 *
 * `load` sets the screen's state itself, after its awaits (never before the
 * first one), and deals with its own errors; a failure only ends the loading.
 *
 * With `live`, it also re-runs on every live-data refresh (every 30 seconds,
 * and after changes made on this computer). Those runs, like `reload()`, are
 * quiet: `loading` stays false, so the screen keeps showing what it has
 * instead of flashing a spinner.
 */
export function useLoad(load: () => Promise<unknown>, deps: DependencyList, { live = false } = {}) {
  const latest = useRef(load)
  useEffect(() => { latest.current = load })

  // The deps of the last run that finished; loading until it matches the current ones.
  const [settled, setSettled] = useState<DependencyList | null>(null)
  useEffect(() => {
    let current = true
    const done = () => { if (current) setSettled(deps) }
    load().then(done, done)
    return () => { current = false }
    // The caller lists what `load` reads, as it would for useEffect.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps)

  const { version } = useLiveData()
  const refresh = live ? version : 0
  const seen = useRef(refresh)
  useEffect(() => {
    if (seen.current === refresh) return
    seen.current = refresh
    latest.current().catch(() => {})
  }, [refresh])

  const reload = useCallback(() => latest.current(), [])
  const loading = settled === null || settled.length !== deps.length || settled.some((d, i) => !Object.is(d, deps[i]))
  return { loading, reload }
}
