// @vitest-environment jsdom
// Saving: every change is kept on this computer first, then sent, and the
// screen waits up to 10 seconds for the answer. See docs/adr/0001.
// What happens to changes made offline is in offline.test.tsx.
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Parent, Staff, Student } from '../lib/api'
import type { Review, Saved } from '../lib/offline/outbox'

const SESSION = {
  accessToken: 'access-1', accessTokenExpiresIn: 900, refreshToken: 'refresh-1',
  user: { id: 'u1', name: 'Ama', email: 'ama@school.test', role: 'school_admin', appRole: 'admin', features: ['students', 'attendance', 'results', 'parents', 'billing'] },
  school: { id: 's1', code: 'ACS', name: 'Test School', status: 'trial' },
}
const KOFI: Student = {
  id: 'st1', studentNo: 'ACS-2026-0001', name: 'Kofi', gender: 'male', dateOfBirth: '2013-01-01', classId: 'c1', className: 'Basic 7', status: 'active',
  phone: '020', address: null, photoUrl: null, admittedOn: '2026-09-01', leftOn: null, leavingNote: null, createdAt: '2026-09-01T08:00:00.000Z', parentId: null, parentName: null, parentPhone: null, parentEmail: null,
}
const YAA: Parent = { id: 'p1', name: 'Yaa', phone: '024', email: 'yaa@home.test', address: null, photoUrl: null, studentCount: 1 }
const CASH = { studentId: 'st1', invoiceId: 'i1', amountMinor: 20_000, method: 'cash' as const }
const REGISTER = { classId: 'c1', date: '2026-09-08', records: [{ studentId: 'st1', status: 'present' as const }] }

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- payloads of every shape
interface Op { opId: string; type: string; payload: any; madeAt: string; atForm?: boolean }
type Answer = Record<string, unknown>

const json = (status: number, body?: unknown, headers?: Record<string, string>) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status, headers })

/** The server: `requests` holds the changes of every /sync/push, in order. */
let requests: Op[][]
let direct: string[]
/** What each of those carried. */
let bodies: unknown[]
let online: boolean
/** The answer to one change. */
let answer: (o: Op) => Answer | Promise<Answer>
/** Instead of `answer`: what happens to a whole request. Return undefined to carry on. */
let intercept: (ops: Op[], body: string) => Response | Promise<Response> | undefined
let reads: (path: string) => unknown
let headers: Record<string, string>

const saved = (o: Op): Answer => ({ status: 'applied', result: { ...o.payload, receiptNo: 'RCT-000001', status: 'success', isProvisional: false } })
const refused = (message: string, more: object = {}): Answer => ({ status: 'rejected', error: { code: 'bad_request', message, ...more } })
const failed = (): Answer => ({ status: 'failed', error: { code: 'internal', message: 'Something went wrong' } })
const lost = () => Promise.reject(new TypeError('Failed to fetch'))
const sent = () => requests.flat()

beforeEach(() => {
  vi.resetModules()
  vi.doUnmock('../lib/config')
  globalThis.indexedDB = new IDBFactory()
  localStorage.clear()
  requests = []; direct = []; bodies = []; online = true; headers = {}
  answer = saved
  intercept = () => undefined
  reads = () => []
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    if (!online) throw new TypeError('Failed to fetch')
    const path = String(url).replace(/^.*\/v1/, '')
    const method = init.method ?? 'GET'
    if (path.startsWith('/auth/')) return json(200, SESSION, headers)
    if (path !== '/sync/push') {
      if (method !== 'GET') { direct.push(`${method} ${path}`); bodies.push(JSON.parse(String(init.body ?? 'null'))) }
      return json(200, reads(path))
    }
    const { operations } = JSON.parse(String(init.body)) as { operations: Op[] }
    requests.push(operations)
    const instead = await intercept(operations, String(init.body))
    if (instead) return instead
    const results = []
    for (const o of operations) results.push({ opId: o.opId, ...(await answer(o)) })
    return json(200, { results }, headers)
  })
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

async function signedIn() {
  const http = await import('../lib/http')
  await http.signInWithEmail('ama@school.test', 'pw')
  const { api } = await import('../lib/api')
  const outbox = await import('../lib/offline/outbox')
  const connection = await import('../lib/offline/connection')
  const { local } = await import('../lib/offline/store')
  const notices: string[] = []
  outbox.onWaiting((label) => notices.push(label))
  const backOnline = async () => { online = true; connection.markOnline(); await outbox.pushChanges() }
  return { http, api, outbox, connection, local, notices, backOnline }
}

/** How long a form waits, shortened so a test doesn't take 10 seconds. */
const waitOnly = (ms: number) =>
  vi.doMock('../lib/config', async (original) => ({ ...await original<object>(), SAVE_WAIT_MS: ms }))

describe('saving while online', () => {
  it('keeps the change on this computer before sending it, and shows what the server saved', async () => {
    const { api, outbox, local, notices } = await signedIn()
    let kept: unknown[] = []
    answer = async (o) => { kept = await local.all('outbox'); return saved(o) }
    const payment = await api.recordPayment(CASH)

    expect(kept).toEqual([expect.objectContaining({ type: 'payment.record', opId: sent()[0].opId })])
    expect(sent()).toEqual([expect.objectContaining({ type: 'payment.record', atForm: true, payload: expect.objectContaining({ ...CASH, id: expect.any(String) }) })])
    expect(payment).toMatchObject({ receiptNo: 'RCT-000001', isProvisional: false })
    expect(outbox.syncState()).toMatchObject({ pending: [], reviews: [] })
    expect(notices).toEqual([])
    expect(direct).toEqual([])
  })

  it('sends all eight kinds of save the same way', async () => {
    const { api } = await signedIn()
    await api.createParent({ name: 'Yaa', phone: '024' })
    await api.updateParent(YAA, { phone: '025' })
    await api.createStudent({ name: 'Esi', gender: 'female', dateOfBirth: '2014-01-01', classId: 'c1' })
    await api.updateStudent(KOFI, { name: 'Kofi A.' })
    await api.addCAEntries({ subjectId: 'm', assessmentType: 'Quiz', maxScore: 10, entries: [{ studentId: 'st1', score: 8 }] })
    await api.saveResults({ subjectId: 'm', termId: 't1', entries: [{ studentId: 'st1', exam: 80, base: null }] })
    await api.saveAttendance(REGISTER)
    await api.recordPayment(CASH)
    expect(sent().map((o) => o.type)).toEqual([
      'parent.create', 'parent.update', 'student.create', 'student.update', 'ca.add', 'result.save', 'attendance.save', 'payment.record',
    ])
    expect(sent().every((o) => o.atForm)).toBe(true)
    expect(direct).toEqual([])
  })

  it('shows a refusal at the form, and keeps nothing', async () => {
    const { api, outbox, notices } = await signedIn()
    answer = () => refused('The payment is more than the balance owed')
    await expect(api.recordPayment(CASH)).rejects.toThrow('The payment is more than the balance owed')
    expect(outbox.syncState()).toMatchObject({ pending: [], reviews: [] })
    expect(notices).toEqual([])
  })

  it('records a payment once when the server saved it but its answer was lost', async () => {
    const { api, outbox, notices, backOnline } = await signedIn()
    intercept = lost
    const payment = await api.recordPayment(CASH)
    expect(payment).toMatchObject({ receiptNo: 'Pending sync', status: 'pending', isProvisional: true })
    expect(notices).toEqual(['Payment · GH₵ 200.00'])

    intercept = () => undefined
    await backOnline()
    const [first, second] = sent()
    expect(second).toMatchObject({ opId: first.opId, payload: { id: first.payload.id }, atForm: false })
    expect(outbox.syncState().pending).toEqual([])
  })

  it('moves on when the server is slow, and a late refusal is not the last word', async () => {
    waitOnly(150)
    const { api, outbox, notices } = await signedIn()
    let release = () => {}
    const slow = new Promise<void>((resolve) => { release = resolve })
    // At the form a register is all or nothing; afterwards it is saved for everyone it can be.
    answer = async (o) => {
      if (!o.atForm) return { status: 'applied', result: { saved: 1 }, leftOut: [{ studentId: 'st2', name: 'Esi', reason: 'moved', className: 'Basic 8' }] }
      await slow
      return refused('Some students are not in this class')
    }
    await api.saveAttendance(REGISTER)
    expect(notices).toEqual(['Attendance · 2026-09-08'])
    expect(outbox.syncState().pending).toHaveLength(1)

    release()
    await outbox.pushChanges()
    expect(sent().map((o) => o.atForm)).toEqual([true, false])
    expect(sent()[1].opId).toBe(sent()[0].opId)
    expect(outbox.syncState()).toMatchObject({ pending: [], reviews: [{ status: 'partial', leftOut: [{ name: 'Esi' }] }] })
  })

  it('sends a change made while another is on its way straight after it', async () => {
    const { api, outbox } = await signedIn()
    const saves = [api.createStudent({ name: 'Esi', gender: 'female', dateOfBirth: '2014-01-01', classId: 'c1' }), api.recordPayment(CASH), api.saveAttendance(REGISTER)]
    await Promise.all(saves)
    expect(sent().map((o) => o.type)).toEqual(['student.create', 'payment.record', 'attendance.save'])
    expect(outbox.syncState().pending).toEqual([])
  })

  it('still sends a change made while an earlier one was failing', async () => {
    const { api, local } = await signedIn()
    let second: Promise<unknown> | undefined
    intercept = async () => {
      if (second) return undefined as unknown as Response
      second = api.saveAttendance(REGISTER)
      await expect.poll(async () => (await local.all('outbox')).length).toBe(2)
      return json(500, { error: { code: 'internal', message: 'Something went wrong' } })
    }
    expect(await api.recordPayment(CASH)).toMatchObject({ receiptNo: 'RCT-000001' })
    await second
    expect(requests.map((ops) => ops.map((o) => o.type))).toEqual([['payment.record'], ['payment.record', 'attendance.save']])
  })

  it('sends changes in the order they were made, even if the clock was put back in between', async () => {
    const { api, backOnline } = await signedIn()
    online = false
    const esi = await api.createStudent({ name: 'Esi', gender: 'female', dateOfBirth: '2014-01-01', classId: 'c1' })
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() - 3 * 60 * 60_000 })
    await api.updateStudent(esi, { classId: 'c2' })
    await backOnline()
    expect(sent().slice(-2).map((o) => o.type)).toEqual(['student.create', 'student.update'])
  })

  it('sends only what the person changed, and what the form showed before', async () => {
    const { api } = await signedIn()
    const input = { name: 'Kofi', gender: 'male' as const, dateOfBirth: '2013-01-01', classId: 'c1', parentId: null, address: null, photoUrl: null }
    await api.updateStudent(KOFI, { ...input, phone: '023' })
    expect(sent().at(-1)!.payload).toEqual({ id: 'st1', changes: { phone: '023' }, before: { phone: '020' } })
    await api.updateParent(YAA, { name: 'Yaa', phone: '024', email: null, address: null, photoUrl: null })
    expect(sent().at(-1)!.payload).toEqual({ id: 'p1', changes: { email: null }, before: { email: 'yaa@home.test' } })

    const before = sent().length
    expect(await api.updateStudent(KOFI, { ...input, phone: '020' })).toBe(KOFI) // nothing changed
    expect(sent()).toHaveLength(before)
  })

  it('does not send a large old photo along only to compare it: both would not fit', async () => {
    const { api } = await signedIn()
    const old = 'data:image/png;base64,' + 'A'.repeat(900_000)
    await api.updateStudent({ ...KOFI, photoUrl: old }, { photoUrl: 'data:image/jpeg;base64,BB' })
    expect(sent()[0].payload).toEqual({ id: 'st1', changes: { photoUrl: 'data:image/jpeg;base64,BB' }, before: {} })
  })

  it('keeps the photo when the answer comes back a second time, without it', async () => {
    const { api } = await signedIn()
    const photoUrl = 'data:image/png;base64,AA'
    const stored: Partial<Student> = { ...KOFI, name: 'Kofi A' }
    delete stored.photoUrl
    answer = () => ({ status: 'applied', replayed: true, result: stored })
    expect(await api.updateStudent({ ...KOFI, photoUrl }, { name: 'Kofi A' })).toMatchObject({ name: 'Kofi A', photoUrl })
    expect(await api.updateStudent(KOFI, { name: 'Kofi A', photoUrl })).toMatchObject({ photoUrl })
  })

  it('names the pupils a register was refused for', async () => {
    const { api } = await signedIn()
    const leftOut = [{ studentId: 'st1', name: 'Kofi', reason: 'moved', className: 'Basic 8' }, { studentId: 'st9', name: null, reason: 'not_found', className: null }]
    answer = () => refused('Some students are not in this class', { details: { leftOut } })
    await expect(api.saveAttendance(REGISTER)).rejects.toMatchObject({
      message: 'Some students are not in this class: Kofi (now in Basic 8), a pupil not on the school’s records', details: { leftOut },
    })
  })

  it('explains straight away when the school’s changes are paused, and keeps what was already waiting', async () => {
    const { api, outbox, connection } = await signedIn()
    online = false
    await api.recordPayment(CASH)
    online = true
    connection.markOnline()
    intercept = () => json(402, { error: { code: 'subscription_inactive', message: 'Changes are paused until an administrator renews it.' } })
    await expect(api.saveAttendance(REGISTER)).rejects.toThrow('Changes are paused')
    expect(outbox.syncState()).toMatchObject({ pending: [{ type: 'payment.record' }], reviews: [] })
  })

  it('still saves when this computer cannot keep anything', async () => {
    const { api, local } = await signedIn()
    vi.spyOn(local, 'set').mockRejectedValue(new DOMException('full', 'QuotaExceededError'))
    expect(await api.recordPayment(CASH)).toMatchObject({ receiptNo: 'RCT-000001' })
    answer = () => refused('The payment is more than the balance owed')
    await expect(api.recordPayment(CASH)).rejects.toThrow('more than the balance')
    online = false // cut off during the save: nobody knows whether it arrived
    await expect(api.recordPayment(CASH)).rejects.toThrow(/did not answer.*check whether it was saved/i)
    await expect(api.recordPayment(CASH)).rejects.toThrow(/could not keep.*nothing was saved/i)
  })
})

describe('editing a staff member', () => {
  const YAW: Staff = { id: 'sf1', staffNo: 'STF-0001', name: 'Yaw', jobTitle: 'Teacher', phone: '024', email: null, subject: 'French', classId: 'c1', className: 'JHS 1', userId: null, loginRole: null, loginStatus: null }

  it('sends only what changed, so that what someone else changed meanwhile stays', async () => {
    const { api } = await signedIn()
    reads = () => ({ id: 'sf1', phone: null })
    const now = await api.updateStaff(YAW, { name: 'Yaw', jobTitle: 'Teacher', phone: null, email: null, subject: 'French', classId: 'c1' })
    expect([direct, bodies]).toEqual([['PATCH /staff/sf1'], [{ phone: null }]])
    expect(now).toMatchObject({ name: 'Yaw', phone: null, subject: 'French' })
  })

  it('sends nothing when nothing changed', async () => {
    const { api } = await signedIn()
    expect(await api.updateStaff(YAW, { name: 'Yaw', phone: '024', email: null })).toBe(YAW)
    expect(direct).toEqual([])
  })
})

describe('changes the server has trouble with', () => {
  /** Tries again once enough time has passed since the last one. */
  const later = async (outbox: { pushChanges(): Promise<void> }) => {
    vi.setSystemTime(Date.now() + 31_000)
    await outbox.pushChanges()
  }

  it('sets a change aside after three tries, to be sent again when someone says so', async () => {
    const { api, outbox } = await signedIn()
    vi.useFakeTimers({ toFake: ['Date'] })
    answer = (o) => (o.type === 'payment.record' ? failed() : saved(o))
    expect(await api.recordPayment(CASH)).toMatchObject({ isProvisional: true })
    // Other saves go on, and don't use up its tries.
    await api.saveAttendance(REGISTER)
    await api.saveAttendance({ ...REGISTER, date: '2026-09-09' })
    expect(outbox.syncState()).toMatchObject({ pending: [{ type: 'payment.record' }], reviews: [] })
    await later(outbox)
    await later(outbox)

    const [review] = outbox.syncState().reviews
    expect(outbox.syncState().pending).toEqual([])
    expect(review).toMatchObject({ type: 'payment.record', status: 'failed' })
    expect(sent().filter((o) => o.type === 'payment.record')).toHaveLength(3)
    // The money was taken, so it can't just be dismissed.
    await expect(outbox.dismissReview(review.opId)).rejects.toThrow(/payment was received/)

    answer = saved
    await outbox.tryAgain(review)
    await outbox.pushChanges()
    expect(sent().at(-1)).toMatchObject({ opId: review.opId, payload: review.payload })
    expect(outbox.syncState()).toMatchObject({ pending: [], reviews: [] })
  })

  it('holds back what depends on a change that has not gone through yet', async () => {
    const { api, outbox, backOnline } = await signedIn()
    vi.useFakeTimers({ toFake: ['Date'] })
    online = false
    const esi = await api.createStudent({ name: 'Esi', gender: 'female', dateOfBirth: '2014-01-01', classId: 'c1' })
    await api.saveAttendance({ ...REGISTER, records: [{ studentId: esi.id, status: 'present' }] })
    await api.recordPayment(CASH)
    let broken = true
    answer = (o) => (o.type === 'student.create' && broken ? failed() : saved(o))
    await backOnline()
    // Sent before Esi is on the records, the register would leave her out.
    expect(sent().map((o) => o.type)).not.toContain('attendance.save')
    expect(outbox.syncState().pending.map((c) => c.type)).toEqual(['student.create', 'attendance.save'])

    broken = false
    await later(outbox)
    expect(sent().slice(-2).map((o) => o.type)).toEqual(['student.create', 'attendance.save'])
    expect(outbox.syncState().pending).toEqual([])
  })

  it('never sends more than the server takes at once, and one that is too large does not block the rest', async () => {
    const { api, outbox, backOnline } = await signedIn()
    online = false
    const admit = (name: string, size: number) => api.createStudent({
      name, gender: 'female', dateOfBirth: '2014-01-01', classId: 'c1', photoUrl: `data:image/png;base64,${'A'.repeat(size)}`,
    })
    for (const name of ['Ama', 'Esi', 'Yaa']) await admit(name, 600_000)
    await admit('Huge', 2_000_000)
    await api.recordPayment(CASH)
    intercept = (_ops, body) => (body.length > 1024 * 1024 ? json(413, { error: { code: 'bad_request', message: 'Request body is too large' } }) : undefined)
    await backOnline()
    expect(outbox.syncState().pending).toEqual([])
    expect(outbox.syncState().reviews).toEqual([expect.objectContaining({ status: 'rejected', label: 'New student · Huge' })])
    expect(sent().filter((o) => o.type === 'payment.record')).toHaveLength(1)
  })

  it('sends changes one by one when the server refuses to take them together', async () => {
    const { api, outbox, backOnline } = await signedIn()
    online = false
    await api.recordPayment(CASH)
    await api.saveAttendance(REGISTER)
    await api.recordPayment({ ...CASH, amountMinor: 1 })
    intercept = (ops) => (ops.some((o) => o.payload.amountMinor === 1) ? json(400, { error: { code: 'validation', message: 'Not valid' } }) : undefined)
    await backOnline()
    expect(outbox.syncState().pending).toEqual([])
    expect(outbox.syncState().reviews).toEqual([expect.objectContaining({ status: 'rejected', payload: expect.objectContaining({ amountMinor: 1 }) })])
  })

  it('keeps everything, untried, while the server itself is in trouble', async () => {
    const { api, outbox } = await signedIn()
    vi.useFakeTimers({ toFake: ['Date'] })
    intercept = () => json(500, { error: { code: 'internal', message: 'Something went wrong' } })
    expect(await api.recordPayment(CASH)).toMatchObject({ isProvisional: true })
    for (let i = 0; i < 4; i++) await later(outbox)
    expect(outbox.syncState()).toMatchObject({ pending: [{ type: 'payment.record' }], reviews: [] })
  })
})

describe('when someone else changed the same thing', () => {
  const theirs = { ...KOFI, name: 'Kofi A.', phone: '022', address: 'Kumasi' }
  const conflicts = [{ field: 'phone', before: '020', server: '022', mine: '023' }, { field: 'address', before: null, server: 'Kumasi', mine: 'Accra' }]
  const input = { name: 'Kofi A.', phone: '023', address: 'Accra' }
  /** The person at the form: `choose` gets each conflict they are shown. */
  async function atForm(choose: (review: Review, decide: (r: Review, mine: ReadonlySet<string>) => Promise<Saved>) => Promise<Saved | null>) {
    const app = await signedIn()
    const asked: Review[] = []
    app.outbox.onConflict((review) => { asked.push(review); return choose(review, app.outbox.decide) })
    answer = (o) => (sent().indexOf(o) === 0 ? { status: 'conflict', result: theirs, conflicts } : { status: 'applied', result: { ...theirs, ...o.payload.changes } })
    return { ...app, asked }
  }

  it('asks the person at the form, and puts only what they chose in place of the other version', async () => {
    const { api, outbox, asked } = await atForm((review, decide) => decide(review, new Set(['phone'])))
    expect(await api.updateStudent(KOFI, input)).toMatchObject({ name: 'Kofi A.', phone: '023', address: 'Kumasi' })
    expect(asked).toEqual([expect.objectContaining({ status: 'conflict', label: 'Edit student · Kofi A.', conflicts })])
    // Compared with the version they were shown, and nothing else goes along.
    expect(sent()[1].payload).toEqual({ id: 'st1', changes: { phone: '023' }, before: { phone: '022' } })
    expect(sent()[1].opId).not.toBe(sent()[0].opId)
    expect(outbox.syncState()).toMatchObject({ pending: [], reviews: [] })
  })

  it('sends nothing when they keep all of the other version', async () => {
    const { api, outbox } = await atForm((review, decide) => decide(review, new Set()))
    expect(await api.updateStudent(KOFI, input)).toMatchObject({ phone: '022', address: 'Kumasi' })
    expect(sent()).toHaveLength(1)
    expect(outbox.syncState().reviews).toEqual([])
  })

  it('keeps it for review from the start, so leaving it for later or closing the app loses nothing', async () => {
    let whileAsking = 0
    const { api, local, outbox } = await atForm(async () => { whileAsking = (await local.all('reviews')).length; return null })
    expect(await api.updateStudent(KOFI, input)).toMatchObject({ phone: '022', address: 'Kumasi' })
    expect(whileAsking).toBe(1)
    expect(outbox.syncState().reviews).toEqual([expect.objectContaining({ status: 'conflict', conflicts })])

    await outbox.decide(outbox.syncState().reviews[0], new Set(['address']))
    expect(sent()[1].payload).toEqual({ id: 'st1', changes: { address: 'Accra' }, before: { address: 'Kumasi' } })
    expect(outbox.syncState().reviews).toEqual([])
  })

  it('asks again when it was changed once more meanwhile', async () => {
    const { api, outbox, asked } = await atForm((review, decide) => decide(review, new Set(['phone'])))
    answer = (o) => {
      const nth = sent().indexOf(o)
      if (nth === 0) return { status: 'conflict', result: theirs, conflicts: [conflicts[0]] }
      if (nth === 1) return { status: 'conflict', result: { ...theirs, phone: '029' }, conflicts: [{ field: 'phone', before: '022', server: '029', mine: '023' }] }
      return { status: 'applied', result: { ...theirs, phone: '023' } }
    }
    expect(await api.updateStudent(KOFI, input)).toMatchObject({ phone: '023' })
    expect(asked).toHaveLength(2)
    expect(sent()[2].payload.before).toEqual({ phone: '029' })
    expect(outbox.syncState().reviews).toEqual([])
  })

  it('still has the conflict when the server refuses their choice', async () => {
    const { api, outbox } = await atForm(async () => null)
    await api.updateStudent(KOFI, input)
    answer = () => refused('Phone is not valid')
    const [review] = outbox.syncState().reviews
    await expect(outbox.decide(review, new Set(['phone']))).rejects.toThrow('Phone is not valid')
    expect(outbox.syncState().reviews).toEqual([review])
  })

  it('does not fold a choice made offline into another waiting change, nor the next one into it', async () => {
    const { api, outbox } = await atForm(async () => null)
    await api.updateStudent(KOFI, input)
    online = false
    await api.updateStudent(theirs, { name: 'Kofi B.' }) // the connection turns out to be gone
    await api.updateStudent(theirs, { name: 'Kofi C.' })
    await outbox.decide(outbox.syncState().reviews[0], new Set(['phone']))
    await api.updateStudent(theirs, { name: 'Kofi D.' })
    expect(outbox.syncState().pending.map((c) => [c.payload.changes, c.payload.before])).toEqual([
      [{ name: 'Kofi B.' }, { name: 'Kofi A.' }], [{ name: 'Kofi C.' }, { name: 'Kofi A.' }],
      [{ phone: '023' }, { phone: '022' }], [{ name: 'Kofi D.' }, { name: 'Kofi A.' }],
    ])
  })

  it('says for which pupils a later register was kept', async () => {
    const { api, outbox, backOnline } = await signedIn()
    online = false
    await api.saveAttendance(REGISTER)
    answer = () => ({ status: 'applied', result: { saved: 0, keptLater: ['st1'] } })
    await backOnline()
    expect(outbox.syncState().reviews).toEqual([expect.objectContaining({ status: 'partial', keptLater: ['st1'] })])
  })
})

describe('exam scores', () => {
  const sheet = (exam: number, was: number | null, esi = 60) => ({ subjectId: 'm', termId: 't1', entries: [
    { studentId: 'st1', exam, base: was === null ? null : { exam: was } }, { studentId: 'st2', exam: esi, base: { exam: 60 } },
  ] })

  it('sends only what changed, with what the sheet showed', async () => {
    const { api } = await signedIn()
    await api.saveResults(sheet(80, 70))
    await api.saveResults(sheet(0, null))
    await api.saveResults(sheet(85, 85)) // nothing changed
    expect(sent().map((o) => o.payload.entries)).toEqual([
      [{ studentId: 'st1', exam: 80, base: { exam: 70 } }],
      [{ studentId: 'st1', exam: 0, base: null }],
    ])
  })

  it('lets the person choose pupil by pupil, and says where the other score stays', async () => {
    const { api, outbox } = await signedIn()
    outbox.onConflict((review) => outbox.decide(review, new Set(['st1'])))
    const conflicts = [
      { studentId: 'st1', base: { exam: 70 }, server: { exam: 75 }, mine: { exam: 80 } },
      { studentId: 'st2', base: { exam: 60 }, server: null, mine: { exam: 66 } },
    ]
    answer = (o) => (sent().indexOf(o) === 0 ? { status: 'conflict', result: { saved: 0 }, conflicts } : { status: 'applied', result: { saved: 1 } })
    expect(await api.saveResults(sheet(80, 70, 66))).toEqual([conflicts[1]])
    expect(sent()[1].payload).toEqual({ subjectId: 'm', termId: 't1', entries: [{ studentId: 'st1', exam: 80, base: { exam: 75 } }] })
  })

  it('compares a correction with the scores still waiting to be sent', async () => {
    const { api } = await signedIn()
    reads = (path) => (path.startsWith('/results') ? [{ id: 'r1', studentId: 'st1', subjectId: 'm', termId: 't1', ca: 40, exam: 70 }] : [])
    await api.getResults({ classId: 'c1', subjectId: 'm', termId: 't1' })
    intercept = lost
    await api.saveResults(sheet(80, 70))
    const [{ exam }] = await api.getResults({ classId: 'c1', subjectId: 'm', termId: 't1' }) // opened again: shows the 80
    await api.saveResults(sheet(85, exam))
    const { pendingChanges } = await import('../lib/offline/outbox')
    expect(pendingChanges('result.save').map((c) => (c.payload.entries as object[])[0])).toEqual([
      expect.objectContaining({ exam: 80, base: { exam: 70 } }), expect.objectContaining({ exam: 85, base: { exam: 80 } }),
    ])
  })
})

describe('new bills', () => {
  const BILL = { studentId: 'st1', termId: 't1', lines: [{ description: 'Tuition', amountMinor: 150_000 }] }

  it('bills once when the answer was lost and the person tries again', async () => {
    const { api, outbox, connection } = await signedIn()
    intercept = lost
    await expect(api.createInvoice(BILL)).rejects.toThrow(/Cannot reach the server/)
    expect(outbox.syncState().pending).toEqual([]) // bills never wait on the computer
    intercept = () => undefined
    connection.markOnline()
    const bill = await api.createInvoice(BILL)
    const [first, second] = sent()
    expect(second).toEqual({ ...first, madeAt: expect.any(String) })
    expect(bill.id).toBe(first.payload.id)

    // Once it is known to be saved, the next bill is a new one.
    await api.createInvoice(BILL)
    expect(sent()[2].payload.id).not.toBe(first.payload.id)
  })

  it('does not add a second bill when the first was saved and then changed', async () => {
    const { api, connection } = await signedIn()
    intercept = lost
    await api.createInvoice(BILL).catch(() => {})
    intercept = () => undefined
    connection.markOnline()
    answer = () => ({ status: 'rejected', error: { code: 'conflict', message: 'That record already exists', details: { constraint: 'student_invoices_pkey' } } })
    await expect(api.createInvoice({ ...BILL, lines: [{ description: 'Tuition', amountMinor: 140_000 }] })).rejects.toThrow(/earlier bill .* was saved/i)
    const [first, second] = sent()
    expect(second.payload.id).toBe(first.payload.id) // so the server can tell
    expect(second.opId).not.toBe(first.opId)
  })

  it('sends waiting changes first: the pupil may be one of them', async () => {
    const { api, connection } = await signedIn()
    online = false
    const esi = await api.createStudent({ name: 'Esi', gender: 'female', dateOfBirth: '2014-01-01', classId: 'c1' })
    online = true
    connection.markOnline()
    await api.createInvoice({ ...BILL, studentId: esi.id })
    expect(sent().map((o) => o.type)).toEqual(['student.create', 'invoice.create'])
  })
})

describe('the time a change was made', () => {
  it('is right even when this computer’s clock is wrong', async () => {
    const real = Date.now()
    headers = { Date: new Date(real).toUTCString() }
    vi.useFakeTimers({ toFake: ['Date'], now: real - 3 * 60 * 60_000 }) // three hours slow
    const { api, http } = await signedIn()
    online = false
    await api.recordPayment(CASH)
    const { pendingChanges } = await import('../lib/offline/outbox')
    const [change] = pendingChanges()
    expect(Math.abs(Date.parse(change.madeAt) - real)).toBeLessThan(10_000)
    expect(change.payload.paidAt).toBe(change.madeAt)

    // The clock is put right: noticed at the next answer from the server.
    vi.setSystemTime(real + 60_000)
    online = true
    headers = { Date: new Date(real + 60_000).toUTCString() }
    await http.signInWithEmail('ama@school.test', 'pw')
    const { now } = await import('../lib/offline/clock')
    expect(Math.abs(now().getTime() - (real + 60_000))).toBeLessThan(10_000)
  })
})
