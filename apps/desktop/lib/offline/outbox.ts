/**
 * Changes made while offline wait here, then go to POST /sync/push as soon as
 * the server is reachable. Each has an id made on this computer, so sending
 * it twice is harmless. The server's answer for each:
 *   applied   removed from the queue
 *   conflict  someone changed the same thing meanwhile: kept for review
 *   rejected  not allowed / not valid: kept for review with the reason
 */
import { currentSession, onSessionChange, request, ApiError } from '../http'
import { getDevice } from '../platform'
import { connectionStatus, isReadOnly, onConnectionChange } from './connection'
import { local } from './store'

export type ChangeType =
  | 'attendance.save' | 'ca.add' | 'result.save'
  | 'student.create' | 'student.update'
  | 'parent.create' | 'parent.update'
  | 'payment.record'

export interface QueuedChange {
  opId: string
  type: ChangeType
  payload: Record<string, unknown>
  /** Shown to people, e.g. "Attendance · Basic 7 · 8 Sep". */
  label: string
  madeAt: string
  userId: string
  schoolId: string
}

export interface Review extends QueuedChange {
  status: 'conflict' | 'rejected'
  conflicts?: unknown[]
  error?: { code: string; message: string; details?: unknown }
  receivedAt: string
}

export interface SyncState {
  pending: QueuedChange[]
  reviews: Review[]
  pushing: boolean
  lastSyncAt: string | null
}

let state: SyncState = { pending: [], reviews: [], pushing: false, lastSyncAt: null }
const listeners = new Set<() => void>()
const syncedListeners = new Set<() => void>()

export function syncState(): SyncState {
  return state
}

/** For useSyncExternalStore. */
export function subscribeSync(fn: () => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

/** Called after changes were applied on the server (screens re-fetch). */
export function onSynced(fn: () => void): () => void {
  syncedListeners.add(fn)
  return () => syncedListeners.delete(fn)
}

function mine<T extends QueuedChange>(rows: T[]): T[] {
  const s = currentSession()
  if (!s) return []
  return rows.filter((r) => r.userId === s.user.id && r.schoolId === s.school.id)
    .sort((a, b) => a.madeAt.localeCompare(b.madeAt))
}

/** Re-reads the queue and reviews for the signed-in user. */
export async function refreshSyncState(): Promise<void> {
  const [pending, reviews, lastSyncAt] = await Promise.all([
    local.all<QueuedChange>('outbox'),
    local.all<Review>('reviews'),
    local.get<string>('meta', 'lastSyncAt'),
  ])
  state = { ...state, pending: mine(pending), reviews: mine(reviews), lastSyncAt: lastSyncAt ?? null }
  listeners.forEach((fn) => fn())
}

/** Pending changes of one kind for the signed-in user (for showing them on screen before they sync). */
export function pendingChanges(type?: ChangeType): QueuedChange[] {
  return type ? state.pending.filter((c) => c.type === type) : state.pending
}

export class ReadOnlyError extends Error {
  constructor() {
    super('This computer has not reached the server for more than 7 days. Connect to the internet to make changes again.')
  }
}

/** Saves a change made offline and tries to send it. */
export async function enqueue(type: ChangeType, payload: Record<string, unknown>, label: string): Promise<QueuedChange> {
  if (isReadOnly()) throw new ReadOnlyError()
  const session = currentSession()
  if (!session) throw new Error('Sign in again to save changes.')
  const change: QueuedChange = {
    opId: crypto.randomUUID(), type, payload, label,
    madeAt: new Date().toISOString(), userId: session.user.id, schoolId: session.school.id,
  }
  await local.set('outbox', change.opId, change)
  await refreshSyncState()
  pushChanges().catch(() => {})
  return change
}

let pushing: Promise<void> | null = null

/** Sends waiting changes, oldest first. Safe to call often. */
export function pushChanges(): Promise<void> {
  if (connectionStatus() === 'offline' || !currentSession()) return Promise.resolve()
  pushing ??= (async () => {
    try {
      const queued = mine(await local.all<QueuedChange>('outbox'))
      if (queued.length === 0) return
      state = { ...state, pushing: true }
      listeners.forEach((fn) => fn())
      const device = await getDevice()
      let applied = 0
      for (let i = 0; i < queued.length; i += 50) {
        const batch = queued.slice(i, i + 50)
        const res = await request<{ results: { opId: string; status: Review['status'] | 'applied'; conflicts?: unknown[]; error?: Review['error'] }[] }>(
          'POST', '/sync/push',
          { deviceId: device.id, operations: batch.map(({ opId, type, payload, madeAt }) => ({ opId, type, payload, madeAt })) },
        )
        for (const r of res.results) {
          const change = batch.find((c) => c.opId === r.opId)
          if (!change) continue
          if (r.status === 'applied') {
            applied++
          } else {
            const review: Review = { ...change, status: r.status, conflicts: r.conflicts, error: r.error, receivedAt: new Date().toISOString() }
            await local.set('reviews', change.opId, review)
          }
          await local.delete('outbox', change.opId)
        }
      }
      await local.set('meta', 'lastSyncAt', new Date().toISOString())
      if (applied > 0) syncedListeners.forEach((fn) => fn())
    } catch (err) {
      // Offline again or signed out: the changes stay queued for next time.
      if (!(err instanceof ApiError)) throw err
    } finally {
      state = { ...state, pushing: false }
      pushing = null
      await refreshSyncState()
    }
  })()
  return pushing
}

/** Drop a flagged or refused change (keep what the server has). */
export async function dismissReview(opId: string): Promise<void> {
  await local.delete('reviews', opId)
  await refreshSyncState()
}

/** After reviewing a conflict: send the change again, overwriting the server's version. */
export async function resendForced(review: Review): Promise<void> {
  await local.delete('reviews', review.opId)
  await enqueue(review.type, { ...review.payload, force: true }, review.label)
}

/** Background sync: failures (e.g. no offline storage) leave the queue for the next try. */
const quietly = (p: Promise<unknown>) => { p.catch(() => {}) }

if (typeof window !== 'undefined') {
  onConnectionChange((s) => { if (s === 'online') quietly(pushChanges()) })
  onSessionChange((s) => { quietly(refreshSyncState().then(() => (s ? pushChanges() : undefined))) })
  setInterval(() => quietly(pushChanges()), 30_000)
}
