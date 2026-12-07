'use client'
import { useSyncExternalStore } from 'react'

const noSubscription = () => () => {}

/**
 * False while the page is being pre-rendered and on the first render in the
 * app, true after that. For things that only exist in the app (localStorage,
 * entrance animations) without a mismatch between the two renders.
 */
export function useHydrated(): boolean {
  return useSyncExternalStore(noSubscription, () => true, () => false)
}

/** A saved value from localStorage, read once the app is running ('' before). */
export function useStoredValue(key: string): string {
  return useSyncExternalStore(noSubscription, () => localStorage.getItem(key) ?? '', () => '')
}
