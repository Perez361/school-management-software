// @vitest-environment jsdom
// Loading a screen's data: when it counts as loading, and quiet refreshes.
import { describe, it, expect, vi } from 'vitest'
import { renderHook, act, waitFor } from '@testing-library/react'
import React from 'react'
import { LiveDataProvider, useLiveData } from '../lib/live-data'
import { useLoad } from '../lib/use-load'

function wrapper({ children }: { children: React.ReactNode }) {
  return React.createElement(LiveDataProvider, null, children)
}

/** A load whose runs finish only when the test says so. */
function controlledLoad() {
  const finishers: (() => void)[] = []
  const load = vi.fn(() => new Promise<void>((resolve) => { finishers.push(resolve) }))
  const finishAll = () => act(async () => { finishers.splice(0).forEach((f) => f()) })
  return { load, finishAll }
}

describe('useLoad', () => {
  it('is loading until the first run finishes', async () => {
    const { load, finishAll } = controlledLoad()
    const { result } = renderHook(() => useLoad(load, []), { wrapper })
    expect(result.current.loading).toBe(true)
    expect(load).toHaveBeenCalledTimes(1)
    await finishAll()
    expect(result.current.loading).toBe(false)
  })

  it('a failed run still ends the loading', async () => {
    const { result } = renderHook(() => useLoad(() => Promise.reject(new Error('offline')), []), { wrapper })
    await waitFor(() => expect(result.current.loading).toBe(false))
  })

  it('loads again, and shows loading, when what it depends on changes', async () => {
    const { load, finishAll } = controlledLoad()
    const { result, rerender } = renderHook(({ classId }) => useLoad(load, [classId]), {
      wrapper, initialProps: { classId: 'a' },
    })
    await finishAll()
    rerender({ classId: 'b' })
    expect(result.current.loading).toBe(true)
    expect(load).toHaveBeenCalledTimes(2)
    await finishAll()
    expect(result.current.loading).toBe(false)
  })

  it('a run overtaken by a newer one does not end the newer one’s loading', async () => {
    const finishers: Record<string, () => void> = {}
    const { result, rerender } = renderHook(({ classId }) => useLoad(
      () => new Promise<void>((resolve) => { finishers[classId] = resolve }), [classId],
    ), { wrapper, initialProps: { classId: 'a' } })
    rerender({ classId: 'b' })
    await act(async () => { finishers.a() })
    expect(result.current.loading).toBe(true)
    await act(async () => { finishers.b() })
    expect(result.current.loading).toBe(false)
  })

  it('with live, refreshes quietly on a live-data bump', async () => {
    const { load, finishAll } = controlledLoad()
    const { result } = renderHook(() => ({ loaded: useLoad(load, [], { live: true }), live: useLiveData() }), { wrapper })
    await finishAll()
    act(() => { result.current.live.bump() })
    expect(load).toHaveBeenCalledTimes(2)
    expect(result.current.loaded.loading).toBe(false)
  })

  it('without live, ignores live-data bumps', async () => {
    const { load, finishAll } = controlledLoad()
    const { result } = renderHook(() => ({ loaded: useLoad(load, []), live: useLiveData() }), { wrapper })
    await finishAll()
    act(() => { result.current.live.bump() })
    expect(load).toHaveBeenCalledTimes(1)
  })

  it('reload() runs the latest load quietly', async () => {
    const { load, finishAll } = controlledLoad()
    const { result } = renderHook(() => useLoad(load, []), { wrapper })
    await finishAll()
    act(() => { void result.current.reload() })
    expect(load).toHaveBeenCalledTimes(2)
    expect(result.current.loading).toBe(false)
  })
})
