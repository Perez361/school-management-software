// @vitest-environment jsdom
// Working offline: saved copies, queued changes, sync and review.
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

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
  return { http, api, refreshOfflineCopy, outbox, connection }
}

describe('reading while offline', () => {
  it('shows the saved copy of a screen when the server cannot be reached', async () => {
    const { api } = await signedIn()
    respond = (c) => c.url.endsWith('/subjects') ? json(200, [{ id: 'm', name: 'Mathematics', code: 'MATH' }]) : json(404)
    await api.getSubjects()
    online = false
    expect(await api.getSubjects()).toEqual([{ id: 'm', name: 'Mathematics', code: 'MATH' }])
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

    const res = await api.saveAttendance({ classId: 'c1', date: '2026-09-08', records: [{ studentId: 'st1', status: 'absent' }] })
    expect(res).toEqual({ saved: 1 })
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

  it('sends offline score edits with the value last seen, and files conflicts for review', async () => {
    const { api, outbox, connection } = await signedIn()
    respond = (c) => c.url.includes('/results')
      ? json(200, [{ id: 'r1', studentId: 'st1', subjectId: 'm', termId: 't1', ca: 40, exam: 80, total: 80, grade: 'A' }])
      : json(200, [])
    await api.getResults({ classId: 'c1', subjectId: 'm', termId: 't1' })

    online = false
    await api.saveResults({ subjectId: 'm', termId: 't1', entries: [{ studentId: 'st1', ca: 20, exam: 40 }] })
    expect(outbox.syncState().pending[0].payload.entries).toEqual([expect.objectContaining({ base: { ca: 40, exam: 80 } })])

    online = true
    respond = (c) => json(200, { results: c.body.operations.map((o: { opId: string }) => ({
      opId: o.opId, status: 'conflict', conflicts: [{ studentId: 'st1', base: { ca: 40, exam: 80 }, server: { ca: 45, exam: 85 }, mine: { ca: 20, exam: 40 } }],
    })) })
    connection.markOnline()
    await outbox.pushChanges()
    expect(outbox.syncState().pending).toHaveLength(0)
    expect(outbox.syncState().reviews).toEqual([expect.objectContaining({ status: 'conflict', type: 'result.save' })])

    // "Use mine": resent with force.
    respond = (c) => json(200, { results: c.body.operations.map((o: { opId: string }) => ({ opId: o.opId, status: 'applied' })) })
    await outbox.resendForced(outbox.syncState().reviews[0])
    await outbox.pushChanges()
    const forced = calls.filter((c) => c.url.endsWith('/sync/push')).at(-1)!
    expect(forced.body.operations[0].payload.force).toBe(true)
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
