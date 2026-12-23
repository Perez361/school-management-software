/**
 * Changes made while offline wait here, then go to POST /sync/push as soon as
 * the server is reachable. Each has an id made on this computer, so sending
 * it twice is harmless. The server's answer for each:
 *   applied   removed from the queue. If it named pupils the server could not
 *             save it for (moved class, not on the records), it is kept as
 *             "partial" so someone sees who was left out.
 *   conflict  someone changed the same thing meanwhile: kept for review
 *   rejected  not allowed / not valid: kept for review with the reason
 *   failed    the server went wrong on this one: it stays queued, to be sent again
 *
 * A correction made before the change it corrects was sent folds into it
 * (see foldTarget), so a register taken and then corrected is one change.
 * Refused cash is never just dismissed: someone keeps it as credit or records
 * that it was handed back. These rules were worked out with the prototype in
 * offline-changes.prototype.html.
 */
import { currentSession, onSessionChange, request, ApiError } from '../http'
import { getDevice } from '../platform'
import { connectionStatus, isReadOnly, onConnectionChange } from './connection'
import { local } from './store'

export type ChangeType =
  | 'attendance.save' | 'ca.add' | 'result.save'
  | 'student.create' | 'student.update'
  | 'parent.create' | 'parent.update'
  | 'payment.record' | 'payment.handBack'

export interface QueuedChange {
  opId: string
  type: ChangeType
  payload: Record<string, unknown>
  /** Shown to people, e.g. "Attendance · Basic 7 · 8 Sep". */
  label: string
  madeAt: string
  userId: string
  schoolId: string
  /** When it was first sent. From then on nothing folds into it: the server may already have it. */
  sentAt?: string
}

/** A pupil the server could not save a change for (the API's LeftOut). */
export interface LeftOut {
  studentId: string
  /** null when the pupil is not on the school's records. */
  name: string | null
  reason: 'moved' | 'not_found'
  className: string | null
}

export interface Review extends QueuedChange {
  /** partial: saved for everyone except the pupils in leftOut. */
  status: 'conflict' | 'rejected' | 'partial'
  conflicts?: unknown[]
  error?: { code: string; message: string; details?: unknown }
  leftOut?: LeftOut[]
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

/**
 * Runs one change to the queue at a time: folding a correction into a change
 * and marking changes as sent can't interleave, so a correction is never
 * folded into a change already on its way to the server.
 */
let queueTail: Promise<unknown> = Promise.resolve()
function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  const run = queueTail.then(fn, fn)
  queueTail = run.catch(() => {})
  return run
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

// ── Folding corrections ─────────────────────────────────────────────────────

/** Pupil fields no other change depends on, so a correction to them can fold into an earlier change. */
const PLAIN_PUPIL_FIELDS = new Set(['name', 'gender', 'dateOfBirth', 'phone', 'address', 'photoUrl'])
/** Changes that add or move pupils and parents: registers and marks made after them may depend on them. */
const PEOPLE = new Set<ChangeType>(['student.create', 'student.update', 'parent.create', 'parent.update'])

type Row = { studentId: string; base?: unknown }
const changesOf = (c: QueuedChange) => (c.payload.changes ?? {}) as Record<string, unknown>

/**
 * The waiting change a new one folds into, or null. Only the latest change to
 * the same register, mark sheet or person; only if it was never sent; and
 * only if nothing in between depends on the order: a register or mark sheet
 * doesn't fold past a pupil or parent being added or changed, and a pupil
 * edit folds only when it touches plain fields such as the name.
 */
function foldTarget(queue: QueuedChange[], change: QueuedChange): QueuedChange | null {
  const p = change.payload
  if (p.force) return null
  let same: (c: QueuedChange) => boolean
  let blocks: (c: QueuedChange) => boolean = () => false
  switch (change.type) {
    case 'attendance.save':
      same = (c) => c.type === 'attendance.save' && c.payload.classId === p.classId && c.payload.date === p.date
      blocks = (c) => PEOPLE.has(c.type)
      break
    case 'result.save':
      same = (c) => c.type === 'result.save' && c.payload.subjectId === p.subjectId && (c.payload.termId ?? null) === (p.termId ?? null)
      blocks = (c) => PEOPLE.has(c.type)
      break
    case 'student.update':
      if (!Object.keys(changesOf(change)).every((k) => PLAIN_PUPIL_FIELDS.has(k))) return null
      same = (c) => (c.type === 'student.update' || c.type === 'student.create') && c.payload.id === p.id
      break
    case 'parent.update':
      same = (c) => (c.type === 'parent.update' || c.type === 'parent.create') && c.payload.id === p.id
      break
    default:
      return null // CA scores, admissions and payments are each their own event
  }
  for (let i = queue.length - 1; i >= 0; i--) {
    const c = queue[i]
    if (same(c)) return c.sentAt || c.payload.force ? null : c
    if (blocks(c)) return null
  }
  return null
}

/** `change` folded into `target`: later values win; an edit keeps the first "before" (the server compares against it). */
function merge(target: QueuedChange, change: QueuedChange): QueuedChange {
  const t = target.payload
  const p = change.payload
  if (change.type === 'attendance.save') {
    const records = new Map((t.records as Row[]).map((r) => [r.studentId, r]))
    for (const r of p.records as Row[]) records.set(r.studentId, r)
    return { ...target, payload: { ...t, ...p, records: [...records.values()] } }
  }
  if (change.type === 'result.save') {
    const entries = new Map((t.entries as Row[]).map((e) => [e.studentId, e]))
    for (const e of p.entries as Row[]) {
      const earlier = entries.get(e.studentId)
      entries.set(e.studentId, earlier && 'base' in earlier ? { ...e, base: earlier.base } : e)
    }
    return { ...target, payload: { ...t, ...p, entries: [...entries.values()] } }
  }
  // A person: into the change that added them, or into an earlier edit.
  if (target.type.endsWith('.create')) return { ...target, payload: { ...t, ...changesOf(change) } }
  return {
    ...target,
    payload: {
      ...t,
      changes: { ...changesOf(target), ...changesOf(change) },
      before: { ...(p.before as object | undefined), ...(t.before as object | undefined) },
    },
  }
}

/**
 * Saves a change made offline and tries to send it. `label` may be worked out
 * from the payload, so a folded change can say what it now holds.
 */
export async function enqueue(
  type: ChangeType,
  payload: Record<string, unknown>,
  label: string | ((payload: Record<string, unknown>) => string),
): Promise<QueuedChange> {
  if (isReadOnly()) throw new ReadOnlyError()
  const session = currentSession()
  if (!session) throw new Error('Sign in again to save changes.')
  const labelOf = (p: Record<string, unknown>) => (typeof label === 'function' ? label(p) : label)
  const change: QueuedChange = {
    opId: crypto.randomUUID(), type, payload, label: labelOf(payload),
    madeAt: new Date().toISOString(), userId: session.user.id, schoolId: session.school.id,
  }
  const saved = await exclusive(async () => {
    const target = foldTarget(mine(await local.all<QueuedChange>('outbox')), change)
    const result = target ? merge(target, change) : change
    if (target && !target.type.endsWith('.create')) result.label = labelOf(result.payload)
    await local.set('outbox', result.opId, result)
    return result
  })
  await refreshSyncState()
  pushChanges().catch(() => {})
  return saved
}

// ── Sending ─────────────────────────────────────────────────────────────────

interface PushResult {
  opId: string
  status: 'applied' | 'conflict' | 'rejected' | 'failed'
  conflicts?: unknown[]
  error?: Review['error']
  leftOut?: LeftOut[]
}

let pushing: Promise<void> | null = null

/** Sends waiting changes, oldest first. Safe to call often. */
export function pushChanges(): Promise<void> {
  if (connectionStatus() === 'offline' || !currentSession()) return Promise.resolve()
  pushing ??= (async () => {
    try {
      // Marked as sent before they go: from here on, corrections wait as changes of their own.
      const queued = await exclusive(async () => {
        const list = mine(await local.all<QueuedChange>('outbox'))
        const now = new Date().toISOString()
        for (const c of list) {
          if (c.sentAt) continue
          c.sentAt = now
          await local.set('outbox', c.opId, c)
        }
        return list
      })
      if (queued.length === 0) return
      state = { ...state, pushing: true }
      listeners.forEach((fn) => fn())
      const device = await getDevice()
      let applied = 0
      for (let i = 0; i < queued.length; i += 50) {
        const batch = queued.slice(i, i + 50)
        const res = await request<{ results: PushResult[] }>(
          'POST', '/sync/push',
          { deviceId: device.id, operations: batch.map(({ opId, type, payload, madeAt }) => ({ opId, type, payload, madeAt })) },
        )
        for (const r of res.results) {
          const change = batch.find((c) => c.opId === r.opId)
          if (!change || r.status === 'failed') continue
          const leftOut = r.leftOut ?? (r.error?.details as { leftOut?: LeftOut[] } | undefined)?.leftOut
          if (r.status === 'applied') {
            applied++
            if (leftOut?.length) {
              const review: Review = { ...change, status: 'partial', leftOut, receivedAt: new Date().toISOString() }
              await local.set('reviews', change.opId, review)
            }
          } else {
            const review: Review = {
              ...change, status: r.status, conflicts: r.conflicts, error: r.error,
              ...(leftOut?.length ? { leftOut } : {}), receivedAt: new Date().toISOString(),
            }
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

// ── Reviewing ───────────────────────────────────────────────────────────────

/** Cash the server refused was still received: it can't just be dismissed. */
export const isRefusedCash = (r: Pick<Review, 'type' | 'status'>) => r.type === 'payment.record' && r.status === 'rejected'

/** Drop a flagged or refused change (keep what the server has), or acknowledge a partial one. */
export async function dismissReview(opId: string): Promise<void> {
  const review = await local.get<Review>('reviews', opId)
  if (review && isRefusedCash(review)) {
    throw new Error('This cash was received: keep it as credit for the pupil, or record that it was handed back.')
  }
  await local.delete('reviews', opId)
  await refreshSyncState()
}

/** After reviewing a conflict: send the change again, overwriting the server's version. */
export async function resendForced(review: Review): Promise<void> {
  await enqueue(review.type, { ...review.payload, force: true }, review.label)
  await local.delete('reviews', review.opId)
  await refreshSyncState()
}

/** Refused cash: record it again on no bill, as credit on the pupil's account. */
export async function keepCashAsCredit(review: Review): Promise<void> {
  if (!isRefusedCash(review)) throw new Error('Only refused cash can be kept as credit.')
  const p = review.payload
  const why = `Kept as credit: ${review.error?.message ?? 'the bill could not take it'}`
  await enqueue('payment.record', {
    ...p, id: crypto.randomUUID(), invoiceId: null, notes: p.notes ? `${String(p.notes)} · ${why}` : why,
  }, `${review.label} · kept as credit`)
  await local.delete('reviews', review.opId)
  await refreshSyncState()
}

/** Refused cash: record that it was handed back, so the money is accounted for. */
export async function recordCashHandedBack(review: Review): Promise<void> {
  if (!isRefusedCash(review)) throw new Error('Only refused cash can be handed back.')
  const p = review.payload
  await enqueue('payment.handBack', {
    studentId: p.studentId, amountMinor: p.amountMinor, refusedOpId: review.opId, reason: review.error?.message,
  }, `${review.label} · handed back`)
  await local.delete('reviews', review.opId)
  await refreshSyncState()
}

/** Background sync: failures (e.g. no offline storage) leave the queue for the next try. */
const quietly = (p: Promise<unknown>) => { p.catch(() => {}) }

if (typeof window !== 'undefined') {
  onConnectionChange((s) => { if (s === 'online') quietly(pushChanges()) })
  onSessionChange((s) => { quietly(refreshSyncState().then(() => (s ? pushChanges() : undefined))) })
  setInterval(() => quietly(pushChanges()), 30_000)
}
