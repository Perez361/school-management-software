// @vitest-environment jsdom
// Working offline: saved copies, queued changes, sync and review.
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { addBills } from '@sms/shared/fees'

const SESSION = {
  accessToken: 'access-1', accessTokenExpiresIn: 900, refreshToken: 'refresh-1',
  user: { id: 'u1', name: 'Ama', email: 'ama@school.test', role: 'school_admin', appRole: 'admin', features: ['students', 'attendance', 'results', 'parents'] },
  school: { id: 's1', code: 'ACS', name: 'Test School', status: 'trial' },
}
const STUDENTS = [
  { id: 'st1', studentNo: 'ACS-2026-0001', name: 'Kofi', gender: 'male', classId: 'c1', className: 'Basic 7', status: 'active', parentId: null },
  { id: 'st2', studentNo: 'ACS-2026-0002', name: 'Esi', gender: 'female', classId: 'c1', className: 'Basic 7', status: 'active', parentId: null },
  { id: 'st3', studentNo: 'ACS-2026-0003', name: 'Yaw', gender: 'male', classId: 'c2', className: 'Basic 8', status: 'active', parentId: null },
]

function json(status: number, body?: unknown) {
  return Promise.resolve(new Response(body === undefined ? null : JSON.stringify(body), { status }))
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- request bodies of every shape
type Call = { url: string; method: string; body?: any }
let calls: Call[]
let online: boolean
let respond: (c: Call) => Promise<Response>

beforeEach(() => {
  vi.resetModules()
  globalThis.indexedDB = new IDBFactory()
  localStorage.clear()
  calls = []
  online = true
  respond = (c) => {
    if (c.url.endsWith('/auth/login') || c.url.endsWith('/auth/refresh')) return json(200, SESSION)
    if (c.url.includes('/students?status=all')) return json(200, STUDENTS)
    if (c.url.endsWith('/classes')) return json(200, [{ id: 'c1', name: 'Basic 7' }, { id: 'c2', name: 'Basic 8' }])
    return json(404, { error: { code: 'not_found', message: 'nope' } })
  }
  vi.stubGlobal('fetch', (url: string, init: RequestInit = {}) => {
    if (!online) return Promise.reject(new TypeError('Failed to fetch'))
    const call = { url: String(url), method: init.method ?? 'GET', body: init.body ? JSON.parse(String(init.body)) : undefined }
    calls.push(call)
    return respond(call)
  })
})
afterEach(() => vi.unstubAllGlobals())

async function signedIn() {
  const http = await import('../lib/http')
  await http.signInWithEmail('ama@school.test', 'pw')
  const { api, refreshOfflineCopy } = await import('../lib/api')
  const outbox = await import('../lib/offline/outbox')
  const connection = await import('../lib/offline/connection')
  /** The connection drops, and the app has noticed. */
  const goOffline = () => { online = false; connection.markOffline() }
  return { http, api, refreshOfflineCopy, outbox, connection, goOffline }
}

describe('reading while offline', () => {
  it('shows the saved copy of a screen when the server cannot be reached', async () => {
    const { api } = await signedIn()
    respond = (c) => c.url.endsWith('/subjects') ? json(200, [{ id: 'm', name: 'Mathematics', code: 'MATH' }]) : json(404)
    await api.getSubjects()
    online = false
    expect(await api.getSubjects()).toEqual([{ id: 'm', name: 'Mathematics', code: 'MATH' }])
  })

  it('answers from the school’s list, not from an older answer about one pupil or class', async () => {
    const { api, refreshOfflineCopy, goOffline } = await signedIn()
    const kofi = STUDENTS[0]
    let left = false
    const now = () => (left ? { ...kofi, status: 'transferred', leftOn: '2026-12-20' } : kofi)
    const answers = respond
    respond = (c) => {
      if (c.url.endsWith('/students/st1')) return json(200, now())
      if (c.url.includes('/students?status=all')) return json(200, [now(), ...STUDENTS.slice(1)])
      if (c.url.includes('/students?classId=c1')) return json(200, left ? [STUDENTS[1]] : STUDENTS.slice(0, 2))
      if (c.url.includes('/attendance?')) return json(200, [{ studentId: 'st1', studentName: 'Kofi', studentNo: '1', id: 'a1', status: 'late' }, { studentId: 'st2', studentName: 'Esi', studentNo: '2', id: 'a2', status: 'present' }])
      return answers(c)
    }
    const look = async () => [(await api.getStudent('st1')).status, (await api.getStudents({ classId: 'c1' })).map((s) => s.name)]
    expect(await look()).toEqual(['active', ['Kofi', 'Esi']])
    await api.getAttendance('c1', '2026-12-21')
    // Someone marks him as left; this computer hears of it with the school's list.
    left = true
    await refreshOfflineCopy()
    goOffline()
    expect(await look()).toEqual(['transferred', ['Esi']])
    expect(await api.getAttendance('c1', '2026-12-21')).toMatchObject([{ studentName: 'Esi', status: 'present' }])
  })

  it('explains when something was never opened on this computer', async () => {
    const { api } = await signedIn()
    online = false
    await expect(api.getSubjects()).rejects.toThrow(/has not been opened on this computer/)
  })

  it('answers student lists offline from the saved school list', async () => {
    const { api, refreshOfflineCopy } = await signedIn()
    await refreshOfflineCopy()
    online = false
    const basic7 = await api.getStudents({ classId: 'c1' })
    expect(basic7.map((s) => s.name)).toEqual(['Kofi', 'Esi'])
    expect((await api.getStudents({ q: 'yaw' })).map((s) => s.id)).toEqual(['st3'])
  })

  it('opens offline as the last signed-in user', async () => {
    await signedIn()
    vi.resetModules()
    online = false
    const http = await import('../lib/http')
    expect(await http.refreshSession()).toBe(true)
    expect(http.currentSession()?.user.name).toBe('Ama')
  })
})

describe('changes made offline', () => {
  it('queues attendance, shows it on the register, and sends it when back online', async () => {
    const { api, refreshOfflineCopy, outbox } = await signedIn()
    await refreshOfflineCopy()
    online = false

    await api.saveAttendance({ classId: 'c1', date: '2026-09-08', records: [{ studentId: 'st1', status: 'absent' }] })
    expect(outbox.syncState().pending).toHaveLength(1)

    // Never opened this day's register online: built from the saved class list, with the change on top.
    const register = await api.getAttendance('c1', '2026-09-08')
    expect(register).toEqual([
      expect.objectContaining({ studentId: 'st1', status: 'absent' }),
      expect.objectContaining({ studentId: 'st2', status: null }),
    ])

    online = true
    respond = (c) => c.url.endsWith('/sync/push')
      ? json(200, { results: c.body.operations.map((o: { opId: string }) => ({ opId: o.opId, status: 'applied' })) })
      : json(200, [])
    const { markOnline } = await import('../lib/offline/connection')
    markOnline()
    await outbox.pushChanges()
    const pushed = calls.find((c) => c.url.endsWith('/sync/push'))!
    expect(pushed.body.operations).toEqual([expect.objectContaining({ type: 'attendance.save', payload: expect.objectContaining({ classId: 'c1' }) })])
    expect(outbox.syncState().pending).toHaveLength(0)
  })

  it('adds a student offline, shown as pending until it syncs', async () => {
    const { api, refreshOfflineCopy } = await signedIn()
    await refreshOfflineCopy()
    online = false
    const created = await api.createStudent({ name: 'Abena', gender: 'female', dateOfBirth: '2014-01-01', classId: 'c1' })
    expect(created).toMatchObject({ studentNo: 'Pending sync', className: 'Basic 7' })
    const list = await api.getStudents({ classId: 'c1' })
    expect(list.map((s) => s.name)).toContain('Abena')
  })

  it('moves a pupil from one class list and register to the other straight away', async () => {
    const { api, refreshOfflineCopy, goOffline } = await signedIn()
    const register = [{ studentId: 'st1', studentName: 'Kofi', studentNo: '1', id: null, status: null }]
    const answers = respond
    respond = (c) => (c.url.includes('/attendance?classId=c1') ? json(200, register) : c.url.includes('/attendance?classId=c2') ? json(200, []) : answers(c))
    await refreshOfflineCopy()
    await api.getAttendance('c1', '2026-09-08'); await api.getAttendance('c2', '2026-09-08')
    goOffline()
    const kofi = await api.getStudent('st1')
    expect(await api.updateStudent(kofi, { classId: 'c2' })).toMatchObject({ classId: 'c2', className: 'Basic 8' })
    const names = async (classId: string) => (await api.getStudents({ classId })).map((s) => s.name)
    expect(await names('c1')).not.toContain(kofi.name)
    expect(await names('c2')).toContain(kofi.name)
    const marks = async (classId: string) => (await api.getAttendance(classId, '2026-09-08')).map((r) => r.studentId)
    expect(await marks('c1')).not.toContain('st1')
    expect(await marks('c2')).toContain('st1')
  })

  it('takes a pupil who left off lists and registers straight away, and puts one back who returns', async () => {
    const { api, refreshOfflineCopy, outbox, goOffline } = await signedIn()
    await refreshOfflineCopy()
    goOffline()
    const names = async (status: 'active' | 'left' | 'all') => (await api.getStudents({ status, classId: 'c1' })).map((s) => s.name).sort()
    const [kofi] = (await api.getStudents({ classId: 'c1' })).filter((s) => s.id === 'st1')
    const left = await api.updateStudent(kofi, { status: 'transferred', leftOn: '2026-12-20', leavingNote: 'To Kumasi' })
    expect(left).toMatchObject({ status: 'transferred', leftOn: '2026-12-20' })
    expect([await names('active'), await names('left'), await names('all')]).toEqual([['Esi'], ['Kofi'], ['Esi', 'Kofi']])
    expect((await api.getAttendance('c1', '2026-12-21')).map((r) => r.studentName)).toEqual(['Esi'])
    expect((await api.getStudent('st1')).leavingNote).toBe('To Kumasi')

    await api.updateStudent(left, { status: 'active', classId: 'c1', leftOn: null, leavingNote: null })
    expect(await names('active')).toEqual(['Esi', 'Kofi'])
    // Two events, in order: a register between them would depend on which it was.
    expect(outbox.syncState().pending.map((c) => c.label)).toEqual(['Student left · Kofi', 'Student came back · Kofi'])
  })

  it('shows a waiting score under its own term only', async () => {
    const { api, goOffline } = await signedIn()
    const result = (termId: string) => ({ id: termId, studentId: 'st1', subjectId: 'm', termId, ca: 40, exam: 80, total: 80, grade: 'A' })
    respond = (c) => json(200, c.url.includes('/results') ? [result('t1'), result('t2')] : [])
    await api.getResults({ studentId: 'st1', allTerms: true })
    goOffline()
    await api.saveResults({ subjectId: 'm', termId: 't2', entries: [{ studentId: 'st1', exam: 90, base: { exam: 80 } }] })
    const shown = await api.getResults({ studentId: 'st1', allTerms: true })
    // No CA scores on this computer, so it keeps the CA the result has.
    expect(shown.map((r) => [r.termId, r.ca, r.exam, r.total])).toEqual([['t1', 40, 80, 80], ['t2', 40, 90, 85]])
  })

  it('works a result out from waiting CA scores and exam marks, as the server will', async () => {
    const { api, refreshOfflineCopy, goOffline } = await signedIn()
    await refreshOfflineCopy()
    const sheet = { classId: 'c1', subjectId: 'm', termId: 't1' }
    const answers = respond
    respond = (c) => c.url.includes('/results') ? json(200, [{ id: 'r1', studentId: 'st1', subjectId: 'm', termId: 't1', ca: 40, exam: 80, total: 80, grade: 'A' }])
      : c.url.includes('/ca-entries') ? json(200, [{ id: 'e1', studentId: 'st1', classId: 'c1', subjectId: 'm', termId: 't1', assessmentType: 'Quiz', score: 8, maxScore: 10 }])
        : answers(c)
    await api.getResults(sheet); await api.getCAEntries(sheet)
    goOffline()

    // The exam sheet shows the new CA, and the results a new total, before anything is sent.
    await api.addCAEntries({ subjectId: 'm', termId: 't1', assessmentType: 'Quiz', maxScore: 10, entries: [{ studentId: 'st1', score: 2 }] })
    expect(await api.getCAScores(sheet)).toEqual([{ studentId: 'st1', subjectId: 'm', termId: 't1', caTotal: 25 }])
    expect(await api.getResults(sheet)).toMatchObject([{ ca: 25, exam: 80, total: 65, grade: 'C' }])
    await api.saveResults({ subjectId: 'm', termId: 't1', entries: [{ studentId: 'st1', exam: 60, base: { exam: 80 } }] })
    expect(await api.getResults(sheet)).toMatchObject([{ ca: 25, exam: 60, total: 55, grade: 'D' }])
  })

  it('knows every bill of the term, also of pupils never opened here, and not an older list of one pupil', async () => {
    const { api, refreshOfflineCopy, goOffline, http } = await signedIn()
    http.currentSession()!.user.features.push('billing')
    const bill = (id: string, studentId: string, classId: string, paidMinor: number) => ({ id, studentId, classId, termId: 't1', invoiceNo: id, status: 'issued', totalMinor: 50_000, paidMinor, balanceMinor: 50_000 - paidMinor })
    let bills: object[] = []
    const answers = respond
    respond = (c) => c.url.endsWith('/school') ? json(200, { id: 's1', currentTerm: { id: 't1' } }) : c.url.includes('/invoices') ? json(200, bills) : answers(c)
    expect(await api.getInvoices({ studentId: 'st1', termId: 't1' })).toEqual([]) // before they were billed
    bills = [bill('i1', 'st1', 'c1', 0), bill('i2', 'st2', 'c2', 20_000)]
    await refreshOfflineCopy()
    expect(await api.getInvoiceTotals('i1')).toBeNull() // online, the bill itself is the answer
    goOffline()

    const ids = async (params: object) => (await api.getInvoices({ ...params, termId: 't1' })).map((i) => i.id)
    expect(await ids({ studentId: 'st1' })).toEqual(['i1'])
    expect(await ids({ classId: 'c2' })).toEqual(['i2'])
    await api.recordPayment({ studentId: 'st1', invoiceId: 'i1', amountMinor: 50_000, method: 'cash' })
    expect(await ids({ status: 'paid' })).toEqual(['i1'])
    expect(await ids({ status: 'part_paid' })).toEqual(['i2'])
    // What the Billing page adds up for its totals: the waiting payment counts.
    expect(addBills(await api.getInvoices({ termId: 't1' }))).toEqual({ totalMinor: 100_000, collectedMinor: 70_000, outstandingMinor: 30_000, overpaidMinor: 0 })
    // Never opened here: the totals and what is waiting, and it says that is all.
    await expect(api.getInvoice('i1')).rejects.toThrow(/offline/)
    expect(await api.getInvoiceTotals('i1')).toMatchObject({ totalsOnly: true, balanceMinor: 0, lines: [], payments: [{ status: 'pending', amountMinor: 50_000 }] })
  })

  it('sends offline score edits with the value last seen, and files conflicts for review', async () => {
    const { api, outbox, connection } = await signedIn()
    respond = (c) => c.url.includes('/results')
      ? json(200, [{ id: 'r1', studentId: 'st1', subjectId: 'm', termId: 't1', ca: 40, exam: 80, total: 80, grade: 'A' }])
      : json(200, [])
    await api.getResults({ classId: 'c1', subjectId: 'm', termId: 't1' })

    online = false
    const [{ exam }] = await api.getResults({ classId: 'c1', subjectId: 'm', termId: 't1' })
    await api.saveResults({ subjectId: 'm', termId: 't1', entries: [{ studentId: 'st1', exam: 40, base: { exam } }] })
    expect(outbox.syncState().pending[0].payload.entries).toEqual([expect.objectContaining({ base: { exam: 80 } })])

    online = true
    respond = (c) => json(200, { results: c.body.operations.map((o: { opId: string }) => ({
      opId: o.opId, status: 'conflict', conflicts: [{ studentId: 'st1', base: { exam: 80 }, server: { exam: 85 }, mine: { exam: 40 } }],
    })) })
    connection.markOnline()
    await outbox.pushChanges()
    expect(outbox.syncState().pending).toHaveLength(0)
    expect(outbox.syncState().reviews).toEqual([expect.objectContaining({ status: 'conflict', type: 'result.save' })])

    // "Use mine": sent as a new change, compared with the score they were shown.
    respond = (c) => json(200, { results: c.body.operations.map((o: { opId: string }) => ({ opId: o.opId, status: 'applied' })) })
    await outbox.decide(outbox.syncState().reviews[0], new Set(['st1']))
    const chosen = calls.filter((c) => c.url.endsWith('/sync/push')).at(-1)!
    expect(chosen.body.operations[0].payload.entries).toEqual([{ studentId: 'st1', exam: 40, base: { exam: 85 } }])
    expect(outbox.syncState().reviews).toHaveLength(0)
  })

  it('stops accepting changes after 7 days without reaching the server', async () => {
    const { api, connection } = await signedIn()
    online = false
    connection.markOffline()
    localStorage.setItem('sms_last_contact', String(Date.now() - 8 * 24 * 60 * 60 * 1000))
    expect(connection.isReadOnly()).toBe(true)
    await expect(api.saveAttendance({ classId: 'c1', date: '2026-09-08', records: [{ studentId: 'st1', status: 'present' }] }))
      .rejects.toThrow(/more than 7 days/)
  })

  it('still shows server errors straight away when online', async () => {
    const { api, outbox } = await signedIn()
    respond = () => json(409, { error: { code: 'conflict', message: 'The payment is more than the balance owed' } })
    await expect(api.recordPayment({ studentId: 'st1', invoiceId: 'i1', amountMinor: 999999, method: 'cash' }))
      .rejects.toThrow(/more than the balance/)
    expect(outbox.syncState().pending).toHaveLength(0)
  })
})

describe('corrections and refusals', () => {
  const pushed = () => calls.filter((c) => c.url.endsWith('/sync/push')).at(-1)!.body.operations
  const answer = (fn: (o: { opId: string; type: string; payload: { studentId?: string } }) => object) =>
    (c: Call) => (c.url.endsWith('/sync/push') ? json(200, { results: c.body.operations.map(fn) }) : json(200, []))

  it('folds a corrected register into the one waiting to be sent', async () => {
    const { api, refreshOfflineCopy, outbox, goOffline } = await signedIn()
    await refreshOfflineCopy()
    goOffline()
    await api.saveAttendance({ classId: 'c1', date: '2026-09-08', records: [{ studentId: 'st1', status: 'present' }, { studentId: 'st2', status: 'absent' }] })
    await api.saveAttendance({ classId: 'c1', date: '2026-09-08', records: [{ studentId: 'st1', status: 'late' }, { studentId: 'st2', status: 'absent' }] })
    // Another class, or another day, is a register of its own.
    await api.saveAttendance({ classId: 'c2', date: '2026-09-08', records: [{ studentId: 'st3', status: 'present' }] })

    const pending = outbox.syncState().pending
    expect(pending).toHaveLength(2)
    expect(pending[0].payload.records).toEqual([{ studentId: 'st1', status: 'late' }, { studentId: 'st2', status: 'absent' }])
    expect(await api.getAttendance('c1', '2026-09-08')).toEqual([
      expect.objectContaining({ studentId: 'st1', status: 'late' }), expect.objectContaining({ studentId: 'st2', status: 'absent' }),
    ])
  })

  it('does not fold a register past a pupil admitted meanwhile', async () => {
    const { api, refreshOfflineCopy, outbox, connection, goOffline } = await signedIn()
    await refreshOfflineCopy()
    goOffline()
    await api.saveAttendance({ classId: 'c1', date: '2026-09-09', records: [{ studentId: 'st1', status: 'present' }] })
    const kwame = await api.createStudent({ name: 'Kwame', gender: 'male', dateOfBirth: '2013-02-05', classId: 'c1' })
    await api.saveAttendance({ classId: 'c1', date: '2026-09-09', records: [{ studentId: 'st1', status: 'present' }, { studentId: kwame.id, status: 'present' }] })
    // Folded into the first, the register would reach the server before Kwame does.
    expect(outbox.syncState().pending.map((c) => c.type)).toEqual(['attendance.save', 'student.create', 'attendance.save'])

    // Sent, but the connection drops before the answer: the server may already have it.
    online = true
    respond = (c) => (c.url.endsWith('/sync/push') ? Promise.reject(new TypeError('Failed to fetch')) : json(200, []))
    connection.markOnline()
    await outbox.pushChanges()
    // The second register waits for the answer about Kwame, so it can still be corrected.
    expect(outbox.syncState().pending.map((c) => !!c.sentAt)).toEqual([true, true, false])
    await api.saveAttendance({ classId: 'c1', date: '2026-09-09', records: [{ studentId: 'st1', status: 'late' }, { studentId: kwame.id, status: 'present' }] })
    expect(outbox.syncState().pending).toHaveLength(3)
  })

  it('does not fold a correction into a register whose answer was lost: the server may have it', async () => {
    const { api, outbox } = await signedIn()
    respond = () => Promise.reject(new TypeError('Failed to fetch'))
    await api.saveAttendance({ classId: 'c1', date: '2026-09-09', records: [{ studentId: 'st1', status: 'present' }] })
    await api.saveAttendance({ classId: 'c1', date: '2026-09-09', records: [{ studentId: 'st1', status: 'late' }] })
    expect(outbox.syncState().pending.map((c) => c.payload.records)).toEqual([[{ studentId: 'st1', status: 'present' }], [{ studentId: 'st1', status: 'late' }]])
  })

  it('folds corrections to a pupil admitted offline into the admission, but not a class move', async () => {
    const { api, refreshOfflineCopy, outbox, goOffline } = await signedIn()
    await refreshOfflineCopy()
    goOffline()
    const kwame = await api.createStudent({ name: 'Kwame Asante', gender: 'male', dateOfBirth: '2013-02-05', classId: 'c1' })
    await api.updateStudent(kwame, { dateOfBirth: '2013-05-02' })
    expect(outbox.syncState().pending).toEqual([expect.objectContaining({ type: 'student.create', payload: expect.objectContaining({ dateOfBirth: '2013-05-02' }) })])

    await api.updateStudent(kwame, { classId: 'c2' })
    expect(outbox.syncState().pending.map((c) => c.type)).toEqual(['student.create', 'student.update'])
  })

  it('keeps a register that was saved for everyone but a moved pupil, to say who was left out', async () => {
    const { api, refreshOfflineCopy, outbox, connection } = await signedIn()
    await refreshOfflineCopy()
    online = false
    await api.saveAttendance({ classId: 'c1', date: '2026-09-10', records: [{ studentId: 'st1', status: 'present' }, { studentId: 'st2', status: 'present' }] })

    online = true
    respond = answer((o) => ({ opId: o.opId, status: 'applied', leftOut: [{ studentId: 'st2', name: 'Esi', reason: 'moved', className: 'Basic 8' }] }))
    connection.markOnline()
    await outbox.pushChanges()
    expect(outbox.syncState().pending).toHaveLength(0)
    const [review] = outbox.syncState().reviews
    expect(review).toMatchObject({ status: 'partial', leftOut: [{ studentId: 'st2', reason: 'moved' }] })
    await outbox.dismissReview(review.opId)
    expect(outbox.syncState().reviews).toHaveLength(0)
  })

  it('can add a pupil whose typed student ID was taken with the next free one', async () => {
    const { api, outbox, goOffline } = await signedIn()
    goOffline()
    const typed = { name: 'Abena', gender: 'female' as const, dateOfBirth: '2014-01-01', classId: 'c1', studentNo: 'ADM/7' }
    expect((await api.createStudent(typed)).studentNo).toBe('ADM/7')
    const sent: { type: string; payload: Record<string, unknown> }[] = []
    respond = (c) => {
      if (!c.url.endsWith('/sync/push')) return json(200, [])
      sent.push(...c.body.operations)
      return json(200, { results: c.body.operations.map((o: { opId: string; payload: { studentNo?: string } }) => (o.payload.studentNo
        ? { opId: o.opId, status: 'rejected', error: { code: 'conflict', message: 'A student with that student ID already exists', details: { constraint: 'students_no_unique' } } }
        : { opId: o.opId, status: 'applied', result: {} })) })
    }
    online = true
    const { markOnline } = await import('../lib/offline/connection')
    markOnline()
    await outbox.pushChanges()
    const [review] = outbox.syncState().reviews
    expect([review.status, outbox.isNumberTaken(review)]).toEqual(['rejected', true])
    await outbox.addWithNextNumber(review)
    await outbox.pushChanges()
    expect(outbox.syncState()).toMatchObject({ pending: [], reviews: [] })
    expect(sent.at(-1)!.payload).toEqual({ id: sent[0].payload.id, name: 'Abena', gender: 'female', dateOfBirth: '2014-01-01', classId: 'c1' })
  })

  it('never lets a refused payment just be dismissed: it is kept as credit or handed back', async () => {
    const { api, refreshOfflineCopy, outbox, connection } = await signedIn()
    await refreshOfflineCopy()
    online = false
    await api.recordPayment({ studentId: 'st1', invoiceId: 'i1', amountMinor: 50_000, method: 'cash' })
    await api.recordPayment({ studentId: 'st2', invoiceId: 'i2', amountMinor: 30_000, method: 'cash' })

    online = true
    respond = answer((o) => ({ opId: o.opId, status: 'rejected', error: { code: 'conflict', message: 'The payment is more than the balance owed' } }))
    connection.markOnline()
    await outbox.pushChanges()
    const [first, second] = outbox.syncState().reviews
    expect(outbox.isUnrecordedPayment(first)).toBe(true)
    await expect(outbox.dismissReview(first.opId)).rejects.toThrow(/payment was received/)

    // Kept as credit: the same money, on no bill.
    respond = answer((o) => ({ opId: o.opId, status: 'applied' }))
    await outbox.keepAsCredit(first)
    await outbox.pushChanges()
    expect(pushed()).toEqual([expect.objectContaining({
      type: 'payment.record', payload: expect.objectContaining({ studentId: 'st1', amountMinor: 50_000, invoiceId: null, notes: expect.stringMatching(/Kept as credit/) }),
    })])

    // Handed back: recorded, so the money is still accounted for.
    await outbox.recordHandedBack(second)
    await outbox.pushChanges()
    expect(pushed()).toEqual([expect.objectContaining({
      type: 'payment.handBack', payload: expect.objectContaining({ studentId: 'st2', amountMinor: 30_000, refusedOpId: second.opId }),
    })])
    expect(outbox.syncState().reviews).toHaveLength(0)
  })

  it('accounts for a refused payment that was the same money as one already recorded', async () => {
    const { api, refreshOfflineCopy, outbox, connection } = await signedIn()
    await refreshOfflineCopy()
    online = false
    await api.recordPayment({ studentId: 'st1', invoiceId: 'i1', amountMinor: 50_000, method: 'cash' })
    await api.recordPayment({ studentId: 'st2', invoiceId: 'i2', amountMinor: 30_000, method: 'cash', notDuplicateOf: ['p-0'] })
    await api.recordPayment({ studentId: 'st3', invoiceId: 'i3', amountMinor: 10_000, method: 'cash' })

    online = true
    respond = answer((o) => ({ opId: o.opId, status: 'rejected', error: {
      code: 'conflict', message: 'The payment is more than the balance owed',
      details: { balanceMinor: 0, ...(o.payload.studentId === 'st3' ? {} : { possibleDuplicate: { id: `p-${o.payload.studentId}` } }) },
    } }))
    connection.markOnline()
    await outbox.pushChanges()
    const [same, different, unlike] = outbox.syncState().reviews
    await expect(outbox.recordAlreadyRecorded(unlike)).rejects.toThrow(/does not look like/)

    respond = answer((o) => ({ opId: o.opId, status: 'applied' }))
    await outbox.recordAlreadyRecorded(same)
    await outbox.pushChanges()
    expect(pushed()).toEqual([expect.objectContaining({
      type: 'payment.alreadyRecorded', payload: { paymentId: 'p-st1', amountMinor: 50_000, refusedOpId: same.opId },
    })])

    // Kept as credit instead: whoever chose that saw the other payment, so it is not asked about again.
    await outbox.keepAsCredit(different)
    await outbox.pushChanges()
    expect(pushed()).toEqual([expect.objectContaining({
      type: 'payment.record', payload: expect.objectContaining({ invoiceId: null, notDuplicateOf: ['p-0', 'p-st2'] }),
    })])
    expect(outbox.syncState().reviews).toEqual([unlike])
  })

  it('asks about a payment that looks like one known on this computer', async () => {
    const { api, outbox, goOffline } = await signedIn()
    const paidAt = '2026-09-08T09:00:00.000Z'
    const recorded = { id: 'p1', receiptNo: 'RCT-1', studentId: 'st1', invoiceId: 'i1', amountMinor: 20_000, method: 'cash', status: 'success', paidAt, notes: null }
    respond = (c) => c.url.endsWith('/invoices/i1')
      ? json(200, { id: 'i1', invoiceNo: 'INV-1', studentId: 'st1', payments: [recorded, { ...recorded, id: 'p0', amountMinor: 700, status: 'reversed' }] }) : json(404)
    await api.getInvoice('i1')
    goOffline()

    const cash = { studentId: 'st1', invoiceId: 'i1', amountMinor: 20_000, method: 'cash' as const, paidAt: '2026-09-08T15:00:00.000Z' }
    const about = (id: string, more: object = {}) => ({ details: { possibleDuplicate: expect.objectContaining({ id, ...more }) } })
    // On the bill as it was last seen here.
    await expect(api.recordPayment(cash)).rejects.toMatchObject(about('p1', { receiptNo: 'RCT-1', invoiceNo: 'INV-1' }))
    expect(outbox.syncState().pending).toHaveLength(0)
    // Said to be different: kept, with the answer, and asked about in its turn.
    const { id } = await api.recordPayment({ ...cash, notDuplicateOf: ['p1'] })
    expect(outbox.syncState().pending).toEqual([expect.objectContaining({ payload: expect.objectContaining({ id, notDuplicateOf: ['p1'] }) })])
    await expect(api.recordPayment({ ...cash, invoiceId: 'i9' })).rejects.toMatchObject(about(id, { receiptNo: 'Pending sync' }))
    // Not the same: reversed, another day, another amount, another pupil.
    await api.recordPayment({ ...cash, amountMinor: 700 })
    await api.recordPayment({ ...cash, paidAt: '2026-09-09T00:00:00.000Z' })
    await api.recordPayment({ ...cash, amountMinor: 20_001 })
    await api.recordPayment({ ...cash, studentId: 'st2', invoiceId: 'i2' })
    expect(outbox.syncState().pending).toHaveLength(5)
  })
})
