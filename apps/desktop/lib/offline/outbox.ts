/**
 * Every save that also works offline goes through here (docs/adr/0001). It is
 * kept on this computer with a permanent id, then sent to POST /sync/push, in
 * the order the changes were made. The id makes sending it twice harmless.
 *
 * save() waits up to 10 seconds for the answer, for the person at the form.
 * Until the server has answered, the change is a waiting change. The answers:
 *   applied   done. If it named pupils the server could not save it for (moved
 *             class, not on the records), it is kept as "partial" so someone
 *             sees who was left out.
 *   conflict  someone changed the same thing meanwhile. Whoever is at the form
 *             chooses which version stays (see decide); until someone has
 *             chosen, it is kept for review
 *   rejected  not allowed / not valid. At the form the person is told, and
 *             nothing is kept; otherwise it is kept for review with the reason
 *   failed    the server went wrong on this one: tried again later, and kept
 *             for review after the third time, so it can't hold up the rest
 *
 * A correction made before the change it corrects was sent folds into it
 * (see foldTarget), so a register taken and then corrected is one change.
 * A payment that could not be recorded is never just dismissed: the money was
 * received. These rules were worked out with the prototype in
 * offline-changes.prototype.html.
 */
import type { LeftOut } from '@sms/shared/answers'
import { SAVE_WAIT_MS } from '../config'
import { currentSession, onSessionChange, request, ApiError } from '../http'
import { getDevice } from '../platform'
import { now } from './clock'
import { conflictKey, overwriting, type Conflict } from './conflicts'
import { connectionStatus, isReadOnly, onConnectionChange } from './connection'
import { leftOutText, possibleDuplicateIn } from './describe'
import { local } from './store'

export type ChangeType =
  | 'attendance.save' | 'ca.add' | 'result.save'
  | 'student.create' | 'student.update'
  | 'parent.create' | 'parent.update'
  | 'payment.record' | 'payment.handBack' | 'payment.alreadyRecorded'
  | 'invoice.create' // online only: never kept here (see sendNow)

export interface QueuedChange {
  opId: string
  type: ChangeType
  payload: Record<string, unknown>
  /** Shown to people, e.g. "Attendance · Basic 7 · 8 Sep". */
  label: string
  madeAt: string
  userId: string
  schoolId: string
  /** Its place in the queue: the clock can be put back, this can't. */
  order?: number
  /** When it was first sent. From then on nothing folds into it: the server may already have it. */
  sentAt?: string
  /** The person's answer to a conflict, compared with the version they were shown: nothing folds into it, nor it into anything. */
  decided?: true
  /** How often the server went wrong on it, and when it last did (this computer's clock). */
  tries?: number
  triedAt?: number
}

/** Just the change, without what the server has said about it so far. */
const asMade = ({ opId, type, payload, label, madeAt, userId, schoolId, order, sentAt, decided }: QueuedChange): QueuedChange =>
  ({ opId, type, payload, label, madeAt, userId, schoolId, order, sentAt, ...(decided ? { decided } : {}) })

export type { LeftOut } from '@sms/shared/answers'

export interface Review extends QueuedChange {
  /**
   * partial: saved for everyone except the pupils in leftOut and keptLater.
   * failed: the server kept going wrong on it, so nothing was saved; it can be sent again.
   */
  status: 'conflict' | 'rejected' | 'partial' | 'failed'
  conflicts?: Conflict[]
  error?: { code: string; message: string; details?: unknown }
  leftOut?: LeftOut[]
  /** Pupils whose attendance someone took again later than this register: the later mark stays. */
  keptLater?: string[]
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

function update(changed: Partial<SyncState>) {
  state = { ...state, ...changed }
  listeners.forEach((fn) => fn())
}

export function syncState(): SyncState {
  return state
}

/** For useSyncExternalStore. */
export function subscribeSync(fn: () => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

/** Called after changes nobody was waiting for were saved on the server (screens re-fetch). */
export function onSynced(fn: () => void): () => void {
  syncedListeners.add(fn)
  return () => syncedListeners.delete(fn)
}

const waitingListeners = new Set<(label: string) => void>()

/** Called with the label of a save the person just made that is kept here, and not answered yet. */
export function onWaiting(fn: (label: string) => void): () => void {
  waitingListeners.add(fn)
  return () => waitingListeners.delete(fn)
}

/** Shows a conflict to the person at the form. Answers with what they decided, or null if they left it for later. */
type Ask = (review: Review) => Promise<Saved | null>
let askAtForm: Ask | null = null

/** Who asks people at a form about a conflict (components/ConflictDialog). */
export function onConflict(ask: Ask): () => void {
  askAtForm = ask
  return () => { if (askAtForm === ask) askAtForm = null }
}

/** The signed-in user's, in the order they were made. */
function mine<T extends QueuedChange>(rows: T[]): T[] {
  const s = currentSession()
  if (!s) return []
  return rows.filter((r) => r.userId === s.user.id && r.schoolId === s.school.id)
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.madeAt.localeCompare(b.madeAt))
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
  update({ pending: mine(pending), reviews: mine(reviews), lastSyncAt: lastSyncAt ?? null })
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
const PLAIN_PUPIL_FIELDS = new Set(['name', 'gender', 'dateOfBirth', 'phone', 'address', 'photoUrl', 'admittedOn'])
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
  if (change.decided) return null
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
    // (force: an overwrite kept by an earlier version of the app.)
    if (same(c)) return c.sentAt || c.decided || c.payload.force ? null : c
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

// ── Keeping a change on this computer ───────────────────────────────────────

/** A label may be worked out from the payload, so a folded change can say what it now holds. */
type Label = string | ((payload: Record<string, unknown>) => string)
const labelOf = (label: Label, payload: Record<string, unknown>) => (typeof label === 'function' ? label(payload) : label)

function newChange(type: ChangeType, payload: Record<string, unknown>, label: Label): QueuedChange {
  if (isReadOnly()) throw new ReadOnlyError()
  const session = currentSession()
  if (!session) throw new Error('Sign in again to save changes.')
  return {
    opId: crypto.randomUUID(), type, payload, label: labelOf(label, payload),
    madeAt: now().toISOString(), userId: session.user.id, schoolId: session.school.id,
  }
}

async function keep(change: QueuedChange, label: Label): Promise<QueuedChange> {
  const kept = await exclusive(async () => {
    const queue = mine(await local.all<QueuedChange>('outbox'))
    const target = change.sentAt ? null : foldTarget(queue, change)
    const result = target ? merge(target, change) : { ...change, order: (queue.at(-1)?.order ?? 0) + 1 }
    if (target && !target.type.endsWith('.create')) result.label = labelOf(label, result.payload)
    await local.set('outbox', result.opId, result)
    return result
  })
  await refreshSyncState()
  return kept
}

/** Keeps a change and sends it when it can, with nobody waiting for the answer. */
export async function enqueue(type: ChangeType, payload: Record<string, unknown>, label: Label): Promise<QueuedChange> {
  const kept = await keep(newChange(type, payload, label), label)
  quietly(pushChanges())
  return kept
}

// ── Saving from a form ──────────────────────────────────────────────────────

export interface Saved {
  /** waiting: it is on this computer, and will be sent. */
  status: 'saved' | 'waiting'
  /** What the server saved. */
  result?: unknown
  /** Where someone else's version stays: they changed it meanwhile, and this person has not put their own in its place. */
  theirs: Conflict[]
}

type Answer = { status: 'saved' | 'conflict'; result: unknown } | { status: 'waiting' }

/** People still at a form, by the change they are waiting for. Not kept: closing the app is leaving the form. */
const forms = new Map<string, { answer: (a: Answer | ApiError) => void; timer: ReturnType<typeof setTimeout> }>()

/** Whoever takes the form answers it, so it is answered once. */
function takeForm(opId: string) {
  const form = forms.get(opId)
  if (form) clearTimeout(form.timer)
  forms.delete(opId)
  return form
}

/**
 * Saves a change for someone at a form: kept on this computer, sent, and
 * answered within 10 seconds. If someone else changed the same thing, they are
 * asked which version stays, however long that takes. Throws if the server
 * refuses it; then nothing is kept, and they can put it right.
 */
export async function save(type: ChangeType, payload: Record<string, unknown>, label: Label, { decided }: { decided?: true } = {}): Promise<Saved> {
  const change: QueuedChange = { ...newChange(type, payload, label), ...(decided ? { decided } : {}) }
  const online = connectionStatus() === 'online'
  // It goes out at once, so nothing may fold into it.
  if (online) change.sentAt = change.madeAt
  let kept: QueuedChange
  try {
    kept = await keep(change, label)
  } catch {
    // This computer can't keep anything (its disk is full, say): send it all the same.
    if (!online) throw new Error('This computer could not keep the change (its disk may be full), and the server can’t be reached. Nothing was saved.')
    const result = await sendNow(change).catch((e) => {
      if (e instanceof ApiError && e.status > 0 && e.status < 500) throw e
      throw new Error('The server did not answer, and this computer could not keep the change (its disk may be full). Check whether it was saved before trying again.')
    })
    return { status: 'saved', result, theirs: [] }
  }
  const answer = !online ? { status: 'waiting' as const } : await new Promise<Answer>((resolve, reject) => {
    forms.set(kept.opId, {
      answer: (a) => (a instanceof ApiError ? reject(a) : resolve(a)),
      timer: setTimeout(() => takeForm(kept.opId)?.answer({ status: 'waiting' }), SAVE_WAIT_MS),
    })
    quietly(pushChanges())
  })
  if (answer.status === 'waiting') {
    waitingListeners.forEach((fn) => fn(kept.label))
    return { status: 'waiting', theirs: [] }
  }
  if (answer.status === 'saved') return { status: 'saved', result: answer.result, theirs: [] }
  // Kept for review already, so it is not lost if they close the app instead of choosing.
  const review = state.reviews.find((r) => r.opId === kept.opId)
  const chosen = review && askAtForm ? await askAtForm(review) : null
  if (chosen) return { ...chosen, result: chosen.result ?? answer.result }
  return { status: 'saved', result: answer.result, theirs: review?.conflicts ?? [] }
}

/**
 * What the person chose for a conflict: `mine` holds the parts (conflictKey)
 * where their own version replaces the other one. The rest stays as the other
 * person left it. Throws if the server refuses it; the conflict is then still there.
 */
export async function decide(review: Review, mine: ReadonlySet<string>): Promise<Saved> {
  const conflicts = review.conflicts ?? []
  const chosen = conflicts.filter((c) => mine.has(conflictKey(c)))
  const saved: Saved = chosen.length === 0 ? { status: 'saved', theirs: [] }
    : await save(review.type, overwriting(review.payload, chosen), review.label, { decided: true })
  await local.delete('reviews', review.opId)
  await refreshSyncState()
  return { ...saved, theirs: [...conflicts.filter((c) => !mine.has(conflictKey(c))), ...saved.theirs] }
}

/**
 * Sends one change without keeping it, for what only works online. Returns
 * what the server saved, or throws. After an error with status 0 or 500 and
 * up, it may or may not have been saved: send it again with the same opId.
 */
export async function sendNow(change: Outgoing): Promise<unknown> {
  const [r] = await post([change], () => true)
  if (r.status === 'applied') return r.result
  if (r.status === 'conflict') throw new ApiError(409, 'conflict', 'Someone else changed this meanwhile. Open it again to see their version.')
  throw refusal(r)
}

// ── Sending ─────────────────────────────────────────────────────────────────

interface PushResult {
  opId: string
  status: 'applied' | 'conflict' | 'rejected' | 'failed'
  result?: unknown
  conflicts?: Conflict[]
  error?: Review['error']
  leftOut?: LeftOut[]
}
type Outgoing = Pick<QueuedChange, 'opId' | 'type' | 'payload' | 'madeAt'>

/** Longer than the server takes to wake up, but not for ever. */
const ANSWER_TIMEOUT_MS = 90_000
const MAX_BATCH = 50
/** The server takes 1 MB at a time; a pupil's photo can be most of that. */
const MAX_BATCH_BYTES = 900_000
/** A change the server went wrong on is tried this often, this far apart, before it is set aside. */
const MAX_TRIES = 3
const RETRY_AFTER_MS = 25_000

const leftOutOf = (error: PushResult['error']) => (error?.details as { leftOut?: LeftOut[] } | undefined)?.leftOut ?? []

function refusal({ status, error }: PushResult) {
  const message = error?.message ?? 'The server could not save this.'
  const who = leftOutText(leftOutOf(error))
  return new ApiError(status === 'failed' ? 500 : 400, error?.code ?? 'error', who ? `${message}: ${who}` : message, error?.details)
}

async function post(changes: Outgoing[], atForm: (opId: string) => boolean): Promise<PushResult[]> {
  const device = await getDevice()
  const { results } = await request<{ results: PushResult[] }>('POST', '/sync/push', {
    deviceId: device.id,
    operations: changes.map(({ opId, type, payload, madeAt }) => ({ opId, type, payload, madeAt, atForm: atForm(opId) })),
  }, { timeoutMs: ANSWER_TIMEOUT_MS })
  return results
}

/**
 * The next changes to send together, marked as sent before they go: from here
 * on, corrections wait as changes of their own. Changes are sent in order; one
 * that builds on an earlier change (a register naming a pupil being added, a
 * correction to a mark sheet) waits until that one has been answered.
 */
function nextBatch(tried: Set<string>, max: number): Promise<QueuedChange[]> {
  return exclusive(async () => {
    const batch: QueuedChange[] = []
    const unanswered: string[] = []
    let bytes = 0
    for (const c of mine(await local.all<QueuedChange>('outbox'))) {
      const payload = JSON.stringify(c.payload)
      const held = tried.has(c.opId)
        || (c.triedAt !== undefined && Math.abs(Date.now() - c.triedAt) < RETRY_AFTER_MS)
        || unanswered.some((id) => payload.includes(id))
      if (PEOPLE.has(c.type)) unanswered.push(String(c.payload.id))
      if (c.type === 'result.save') unanswered.push(String(c.payload.subjectId))
      if (held) continue
      bytes += payload.length
      if (batch.length === max || (batch.length > 0 && bytes > MAX_BATCH_BYTES)) break
      batch.push(c)
    }
    const sentAt = now().toISOString()
    const unsent = batch.filter((c) => !c.sentAt)
    for (const c of unsent) c.sentAt = sentAt
    if (unsent.length > 0) await local.setAll('outbox', unsent.map((c) => [c.opId, c]))
    return batch
  })
}

/** Sends everything that can go now, and deals with each answer. */
async function sendWaiting(): Promise<void> {
  const tried = new Set<string>()
  let max = MAX_BATCH
  while (connectionStatus() === 'online' && currentSession()) {
    const batch = await nextBatch(tried, max)
    if (batch.length === 0) return
    update({ pushing: true })
    const atForm = new Set(batch.map((c) => c.opId).filter((id) => forms.has(id)))
    let paused = false
    let results: PushResult[]
    try {
      results = await post(batch, (id) => atForm.has(id))
    } catch (err) {
      if (!(err instanceof ApiError)) throw err
      // Offline again, signed out, or the server is in trouble: everything waits for next time.
      if (err.status < 400 || err.status >= 500 || err.status === 401 || err.status === 429) return refreshSyncState()
      // The school's changes are paused (402, 403): what is waiting stays, and whoever is at a form is told why.
      paused = err.status === 402 || err.status === 403
      // Otherwise one of these changes can't be taken at all (too large, say): find out which.
      if (!paused && batch.length > 1) { max = 1; continue }
      const { code, message, details } = err
      results = batch.filter((c) => !paused || forms.has(c.opId))
        .map((c) => ({ opId: c.opId, status: 'rejected', error: { code, message, details } }))
      if (results.length === 0) return refreshSyncState()
    }
    if (await settle(batch, results, atForm, tried)) syncedListeners.forEach((fn) => fn())
    if (paused) return
  }
}

/** Deals with the answers to a batch. True if something was saved that nobody was waiting for. */
async function settle(batch: QueuedChange[], results: PushResult[], atForm: Set<string>, tried: Set<string>): Promise<boolean> {
  const answers: (() => void)[] = []
  let savedForLater = false
  for (const c of batch) tried.add(c.opId)
  try {
    for (const r of results) {
      const change = batch.find((c) => c.opId === r.opId)
      if (!change) continue
      const form = takeForm(r.opId)
      const answer = (a: Answer | ApiError) => { if (form) answers.push(() => form.answer(a)) }
      const review = (status: Review['status'], more: Partial<Review> = {}) =>
        local.set('reviews', change.opId, { ...asMade(change), status, ...more, receivedAt: now().toISOString() } satisfies Review)

      if (r.status === 'failed') {
        answer({ status: 'waiting' })
        const tries = (change.tries ?? 0) + 1
        if (tries < MAX_TRIES) {
          await local.set('outbox', change.opId, { ...change, tries, triedAt: Date.now() })
          continue
        }
        await review('failed', { error: r.error })
      } else if (r.status === 'rejected') {
        if (form) {
          answer(refusal(r))
        } else if (atForm.has(r.opId)) {
          // They have moved on since, and a refusal at the form is not final: send it again as one that waited.
          tried.delete(r.opId)
          continue
        } else {
          const leftOut = leftOutOf(r.error)
          await review('rejected', { error: r.error, ...(leftOut.length ? { leftOut } : {}) })
        }
      } else {
        answer({ status: r.status === 'applied' ? 'saved' : 'conflict', result: r.result })
        savedForLater ||= !form
        const later = (r.result as { keptLater?: string[] } | null | undefined)?.keptLater
        const notSaved = { ...(r.leftOut?.length ? { leftOut: r.leftOut } : {}), ...(later?.length ? { keptLater: later } : {}) }
        if (r.status === 'conflict') await review('conflict', { conflicts: r.conflicts, ...notSaved })
        else if (Object.keys(notSaved).length > 0) await review('partial', notSaved)
      }
      await local.delete('outbox', change.opId)
    }
    await local.set('meta', 'lastSyncAt', new Date().toISOString())
    await refreshSyncState()
  } finally {
    answers.forEach((give) => give())
  }
  return savedForLater
}

let running: Promise<void> | null = null
let again = false

/**
 * Sends waiting changes, oldest first. Safe to call often: while it is
 * running, another call makes it look once more before it stops.
 */
export function pushChanges(): Promise<void> {
  again = true
  running ??= (async () => {
    try {
      while (again) {
        again = false
        await sendWaiting()
      }
    } finally {
      running = null
      // Not answered this time round: they are waiting changes now.
      for (const opId of [...forms.keys()]) takeForm(opId)?.answer({ status: 'waiting' })
      if (state.pushing) update({ pushing: false })
    }
  })()
  return running
}

// ── Reviewing ───────────────────────────────────────────────────────────────

/** A payment the server did not record was still received: it can't just be dismissed. */
export const isUnrecordedPayment = (r: Pick<Review, 'type' | 'status'>) =>
  r.type === 'payment.record' && (r.status === 'rejected' || r.status === 'failed')

/** Drop a flagged or refused change (keep what the server has), or acknowledge a partial one. */
export async function dismissReview(opId: string): Promise<void> {
  const review = await local.get<Review>('reviews', opId)
  if (review && isUnrecordedPayment(review)) {
    throw new Error(review.status === 'failed'
      ? 'This payment was received: try sending it again, or record that it was handed back.'
      : 'This payment was received: keep it as credit for the pupil, or record that it was handed back.')
  }
  await local.delete('reviews', opId)
  await refreshSyncState()
}

/** The server went wrong on it too often: back in its place in the queue. It is still the same change. */
export async function tryAgain(review: Review): Promise<void> {
  if (review.status !== 'failed') throw new Error('Only a change the server could not save can be tried again.')
  await local.set('outbox', review.opId, asMade(review))
  await local.delete('reviews', review.opId)
  await refreshSyncState()
  quietly(pushChanges())
}

/** A new pupil refused because someone has the student ID that was typed for them. */
export const isNumberTaken = (r: Review): boolean =>
  r.type === 'student.create' && r.status === 'rejected' && (r.error?.details as { constraint?: string } | undefined)?.constraint === 'students_no_unique'

/** Adds that pupil after all, with the next free student ID. */
export async function addWithNextNumber(review: Review): Promise<void> {
  if (!isNumberTaken(review)) throw new Error('Only a pupil whose student ID was taken can get another one here.')
  const pupil = { ...review.payload }
  delete pupil.studentNo
  await enqueue(review.type, pupil, review.label)
  await local.delete('reviews', review.opId)
  await refreshSyncState()
}

/** A refused payment: record it again on no bill, as credit on the pupil's account. */
export async function keepAsCredit(review: Review): Promise<void> {
  if (!isUnrecordedPayment(review)) throw new Error('Only a payment that was not recorded can be kept as credit.')
  const p = review.payload
  const why = `Kept as credit: ${review.error?.message ?? 'the bill could not take it'}`
  // They were shown the payment it looks like, and chose this instead of "already recorded".
  const other = possibleDuplicateIn(review.error)
  const different = other ? { notDuplicateOf: [...(p.notDuplicateOf as string[] | undefined ?? []), other.id] } : {}
  await enqueue('payment.record', {
    ...p, ...different, id: crypto.randomUUID(), invoiceId: null, notes: p.notes ? `${String(p.notes)} · ${why}` : why,
  }, `${review.label} · kept as credit`)
  await local.delete('reviews', review.opId)
  await refreshSyncState()
}

/** An unrecorded payment: record that it was handed back, so the money is accounted for. */
export async function recordHandedBack(review: Review): Promise<void> {
  if (!isUnrecordedPayment(review)) throw new Error('Only a payment that was not recorded can be handed back.')
  const p = review.payload
  await enqueue('payment.handBack', {
    studentId: p.studentId, amountMinor: p.amountMinor, refusedOpId: review.opId, reason: review.error?.message,
  }, `${review.label} · handed back`)
  await local.delete('reviews', review.opId)
  await refreshSyncState()
}

/** An unrecorded payment that was the same money as the one it looks like: said so, so it is accounted for. */
export async function recordAlreadyRecorded(review: Review): Promise<void> {
  const other = possibleDuplicateIn(review.error)
  if (!isUnrecordedPayment(review) || !other) throw new Error('This payment does not look like one that is already recorded.')
  await enqueue('payment.alreadyRecorded', {
    paymentId: other.id, amountMinor: review.payload.amountMinor, refusedOpId: review.opId,
  }, `${review.label} · already recorded`)
  await local.delete('reviews', review.opId)
  await refreshSyncState()
}

/** Background sync: failures (e.g. no storage on this computer) leave the queue for the next try. */
function quietly(p: Promise<unknown>) { p.catch(() => {}) }

if (typeof window !== 'undefined') {
  // Asks the browser engine not to clear this storage when the disk is nearly full.
  quietly(Promise.resolve(navigator.storage?.persist?.()))
  onConnectionChange((s) => { if (s === 'online') quietly(pushChanges()) })
  onSessionChange((s) => { quietly(refreshSyncState().then(() => (s ? pushChanges() : undefined))) })
  setInterval(() => quietly(pushChanges()), 30_000)
}
