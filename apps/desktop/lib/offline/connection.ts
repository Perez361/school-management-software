/**
 * Whether the server can be reached. Every API call reports back here; while
 * offline the server is checked every 15 seconds so syncing starts as soon as
 * the connection returns.
 */
import { API_URL, OFFLINE_LIMIT_MS } from '../config'

export type ConnectionStatus = 'online' | 'offline'

const LAST_CONTACT_KEY = 'sms_last_contact'
let status: ConnectionStatus = 'online'
let probeTimer: ReturnType<typeof setInterval> | null = null
const listeners = new Set<(s: ConnectionStatus) => void>()

export function connectionStatus(): ConnectionStatus {
  return status
}

export function onConnectionChange(fn: (s: ConnectionStatus) => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

function set(next: ConnectionStatus) {
  if (next === status) return
  status = next
  if (next === 'offline' && !probeTimer && typeof window !== 'undefined') {
    probeTimer = setInterval(() => void probe(), 15_000)
  }
  if (next === 'online' && probeTimer) {
    clearInterval(probeTimer)
    probeTimer = null
  }
  listeners.forEach((fn) => fn(next))
}

/** Called after any response from the server. */
export function markOnline(): void {
  if (typeof localStorage !== 'undefined') localStorage.setItem(LAST_CONTACT_KEY, String(Date.now()))
  set('online')
}

/** Called when a request could not reach the server. */
export function markOffline(): void {
  set('offline')
}

/** When the server was last reached (ms since epoch), or null if never. */
export function lastContactAt(): number | null {
  if (typeof localStorage === 'undefined') return null
  const v = localStorage.getItem(LAST_CONTACT_KEY)
  return v ? Number(v) : null
}

/** Offline for longer than the limit: the app only shows data, no changes. */
export function isReadOnly(now = Date.now()): boolean {
  const last = lastContactAt()
  return status === 'offline' && last !== null && now - last > OFFLINE_LIMIT_MS
}

export async function probe(): Promise<boolean> {
  try {
    const res = await fetch(`${API_URL}/health`, { signal: AbortSignal.timeout(5_000) })
    if (res.ok) { markOnline(); return true }
  } catch { /* still offline */ }
  markOffline()
  return false
}

if (typeof window !== 'undefined') {
  window.addEventListener('offline', () => markOffline())
  window.addEventListener('online', () => void probe())
}
