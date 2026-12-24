// Pupils who leave the school: what stops, what stays, coming back, who can be
// deleted, and student IDs.
import { randomInt, randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ghPhone } from '../src/lib/phone.js'
import { as, fakePaystack, fakePush, fakeSms, hasDatabase, refused, setUp, signUpSchool, type TestContext, type TestSchool } from './helpers.js'

const day = (daysAgo = 0) => new Date(Date.now() - daysAgo * 86_400_000).toISOString().slice(0, 10)
type Named = { name: string }

describe.skipIf(!hasDatabase)('pupils who leave', () => {
  const push = fakePush()
  const sms = fakeSms()
  let ctx: TestContext
  let school: TestSchool
  let admin: ReturnType<typeof as>
  let parent: ReturnType<typeof as>
  let jhs2: string
  let jhs3: string
  let ama: string
  const local = `024${String(randomInt(0, 10_000_000)).padStart(7, '0')}`

  const pupil = (name: string, more: object = {}) =>
    admin.save('student.create', { name, gender: 'male', dateOfBirth: '2013-01-01', classId: jhs2, ...more }) as Promise<{ id: string; studentNo: string; admittedOn: string }>
  const leave = (id: string, more: object = {}) => admin.save('student.update', { id, changes: { status: 'transferred', ...more } })
  const names = async (path: string) => ((await admin.get(path)).body as Named[]).map((s) => s.name)
  const bill = async (studentId: string, amountMinor = 50_000) =>
    (await admin.save('invoice.create', { studentId, lines: [{ description: 'Tuition', amountMinor }] })).id as string
  const register = (records: string[], date: string, atForm = true) => admin.post('/sync/push', { operations: [{
    opId: randomUUID(), type: 'attendance.save', atForm, madeAt: new Date().toISOString(),
    payload: { classId: jhs2, date, records: records.map((studentId) => ({ studentId, status: 'present' })) },
  }] }).then((r) => r.body.results[0])

  beforeAll(async () => {
    ctx = await setUp({ push: push.push, sms: sms.sms, paystack: fakePaystack().client, accessCacheMs: 0 })
    school = await signUpSchool(ctx, 'Leaving School')
    admin = as(ctx, school.token)
    ;[jhs2, jhs3] = await Promise.all(['JHS 2', 'JHS 3'].map(async (name) => (await admin.post('/classes', { name, level: 'JHS' })).body.id))
    ama = (await admin.save('parent.create', { name: 'Ama Mensah', phone: local })).id
    const signIn = (path: string, payload: object) => ctx.app.inject({ method: 'POST', url: `/v1/parent/auth/${path}`, payload })
    await signIn('request-code', { phone: local })
    const code = /(\d{6})/.exec(sms.sent.at(-1)!.message)![1]
    parent = as(ctx, (await signIn('verify', { phone: local, code })).json().accessToken)
  })
  afterAll(async () => {
    // A parent's login outlives the purged school.
    await ctx?.close(() => ctx.db.withBypass((tx) => tx.deleteFrom('users').where('role', '=', 'parent').where('phone', '=', ghPhone(local)!).execute()))
  })

  it('come off every list of the class from then on, and stay on the records', async () => {
    const [kofi, esi] = [await pupil('Kofi'), await pupil('Esi')]
    await register([kofi.id, esi.id], day())
    await admin.save('attendance.save', { classId: jhs2, date: day(), records: [kofi, esi].map((p) => ({ studentId: p.id, status: 'absent' })) })
    expect(await admin.trySave('student.update', { id: kofi.id, changes: { status: 'withdrawn', leftOn: day(-2) } })).toMatchObject(refused('bad_request'))
    const left = await leave(kofi.id, { leftOn: day(1), leavingNote: ' To a school in Kumasi ' })
    expect(left).toMatchObject({ status: 'transferred', leftOn: day(1), leavingNote: 'To a school in Kumasi', className: 'JHS 2' })

    expect(await names('/students')).toEqual(['Esi'])
    expect(await names('/students?status=left')).toEqual(['Kofi'])
    expect(await names('/students?status=all')).toEqual(['Esi', 'Kofi'])
    const register2 = (await admin.get(`/attendance?classId=${jhs2}&date=${day()}`)).body as { studentName: string }[]
    expect(register2.map((r) => r.studentName)).toEqual(['Esi'])
    expect((await admin.get('/classes')).body.find((c: { id: string }) => c.id === jhs2).studentCount).toBe(1)
    const notes = (await admin.get('/notifications')).body as { kind: string; refName: string }[]
    expect(notes.filter((n) => n.kind === 'absent').map((n) => n.refName)).toEqual(['Esi'])

    await admin.post('/fee-items', { name: 'Tuition', amountMinor: 50_000 })
    expect((await admin.post('/invoices/generate', { classId: jhs2 })).body).toEqual({ created: 1 })
    expect((await admin.get('/billing')).body.usage.students).toBe(1)
  })

  it('are on a register up to their last day, and left out of a later one by name', async () => {
    const [yaw, abena] = [await pupil('Yaw'), await pupil('Abena')]
    await leave(yaw.id, { leftOn: day(2) })
    expect(await register([yaw.id, abena.id], day(2), false)).toMatchObject({ status: 'applied', result: { saved: 2 } })
    const later = await register([yaw.id, abena.id], day(1), false)
    expect(later).toMatchObject({ status: 'applied', result: { saved: 1 }, leftOut: [{ studentId: yaw.id, name: 'Yaw', reason: 'left' }] })
    expect(await register([yaw.id, abena.id], day(1))).toMatchObject({ ...refused('bad_request'), error: { details: { leftOut: [{ reason: 'left' }] } } })
  })

  it('leave today unless a day is given, and can come back to a class of the school’s choosing', async () => {
    const kwame = await pupil('Kwame')
    expect(await admin.save('student.update', { id: kwame.id, changes: { status: 'withdrawn', leavingNote: 'Moved away' } })).toMatchObject({ leftOn: day(), leavingNote: 'Moved away' })
    const back = await admin.save('student.update', { id: kwame.id, changes: { status: 'active', classId: jhs3 } })
    expect(back).toMatchObject({ status: 'active', className: 'JHS 3', leftOn: null, leavingNote: null })
    // What it was before is in the activity log.
    const log = await ctx.db.withSchool(school.id, (tx) => tx.selectFrom('auditLog').select('data').where('entityId', '=', kwame.id).where('action', '=', 'student.update').orderBy('id', 'desc').executeTakeFirstOrThrow())
    expect(log.data).toMatchObject({ status: 'active', was: { status: 'withdrawn', leftOn: day(), leavingNote: 'Moved away' } })
  })

  it('are compared when two people mark the same pupil', async () => {
    const adjoa = await pupil('Adjoa')
    await leave(adjoa.id, { leftOn: day(1) })
    const second = await admin.trySave('student.update', { id: adjoa.id, changes: { status: 'withdrawn', leftOn: day(1), leavingNote: 'Moved' }, before: { status: 'active', leftOn: null, leavingNote: null } })
    expect(second).toMatchObject({ status: 'conflict', conflicts: [{ field: 'status', server: 'transferred', mine: 'withdrawn' }] })
    expect(second.result).toMatchObject({ status: 'transferred', leftOn: day(1), leavingNote: 'Moved' })
  })

  it('have a leaving day when a class graduates, and a mistake can be undone', async () => {
    const [one, two] = [await pupil('Graduate One', { classId: jhs3 }), await pupil('Graduate Two', { classId: jhs3 })]
    await admin.post('/promotions', { classId: jhs3, nextClassId: null })
    expect((await admin.get(`/students/${one.id}`)).body).toMatchObject({ status: 'graduated', leftOn: day() })
    expect(await admin.save('student.update', { id: two.id, changes: { status: 'active', classId: jhs3 } })).toMatchObject({ status: 'active', leftOn: null })
    expect(await names('/students?status=graduated')).toEqual(expect.arrayContaining(['Graduate One']))
  })

  it('still pay what they owe, at the school or online, and their parent sees everything but new notices', async () => {
    await admin.put('/payouts', { kind: 'mobile_money', bankCode: 'MTN', accountNumber: '0244000001', accountName: 'Leaving School' })
    const [here, gone] = [await pupil('Child Here', { parentId: ama, classId: jhs3 }), await pupil('Child Gone', { parentId: ama })]
    const owed = await bill(gone.id)
    await admin.post('/notices', { kind: 'general', title: 'Before', body: 'Sent while they were here', classId: jhs2 })
    await leave(gone.id)
    await admin.save('payment.record', { studentId: gone.id, invoiceId: owed, amountMinor: 20_000, method: 'cash' })

    const { children } = (await parent.get('/parent/me')).body
    expect(children.map((c: { name: string; status: string; leftOn: string | null }) => [c.name, c.status, c.leftOn])).toEqual([['Child Here', 'active', null], ['Child Gone', 'transferred', day()]])
    expect((await parent.get(`/parent/children/${gone.id}`)).body).toMatchObject({ status: 'transferred', leftOn: day(), owedMinor: 30_000 })
    expect((await parent.get(`/parent/children/${gone.id}/fees`)).body.invoices).toHaveLength(1)
    const checkout = await parent.post(`/parent/invoices/${owed}/checkout`, { email: 'ama@home.test' })
    expect(checkout.status, JSON.stringify(checkout.body)).toBe(200)

    const titles = async () => ((await parent.get('/parent/notices')).body as { title: string }[]).map((n) => n.title)
    expect(await titles()).toEqual(['Before'])
    // Had they left yesterday, today's notice to the class would not be for them.
    await admin.save('student.update', { id: gone.id, changes: { leftOn: day(1) } })
    expect(await titles()).toEqual([])
    push.sent.length = 0
    expect((await admin.post('/notices', { kind: 'general', title: 'After', body: 'Sent after they left', classId: jhs2 })).body.parentsReached).toBeGreaterThan(0)
    await admin.post('/notices', { kind: 'general', title: 'Everyone', body: 'For the whole school' })
    expect(await titles()).toEqual(['Everyone']) // through Child Here
    await leave(here.id, { leftOn: day(1) })
    expect(await titles()).toEqual([])
  })

  it('are never deleted with their records: only a pupil added by mistake can be', async () => {
    const mistake = await pupil('Added Twice')
    const wrongBill = await bill(mistake.id)
    const wrongPayment = await admin.save('payment.record', { studentId: mistake.id, invoiceId: wrongBill, amountMinor: 1_000, method: 'cash' })
    const attempt = () => admin.delete(`/students/${mistake.id}`)
    expect(await attempt()).toMatchObject({ status: 409, body: { error: { message: expect.stringContaining('Added Twice has bills and payments on the records, so can’t be deleted.') } } })
    // Mistakes that were put right don't hold it back.
    await admin.post(`/payments/${wrongPayment.id}/reverse`, { reason: 'Entered by mistake' })
    await admin.post(`/invoices/${wrongBill}/void`, { reason: 'Entered by mistake' })
    expect((await attempt()).status).toBe(204)
    expect((await attempt()).status).toBe(404)

    const math = (await admin.get('/subjects')).body.find((s: { code: string }) => s.code === 'MATH').id
    const [marked, present] = [await pupil('Has Marks'), await pupil('Was Present')]
    await admin.save('ca.add', { subjectId: math, assessmentType: 'Quiz', maxScore: 10, entries: [{ studentId: marked.id, score: 5 }] })
    await register([present.id], day())
    expect((await admin.delete(`/students/${marked.id}`)).body.error.details).toEqual({ records: ['marks'] })
    expect((await admin.delete(`/students/${present.id}`)).body.error).toMatchObject({ message: expect.stringMatching(/mark them as left on their page\.$/), details: { records: ['attendance'] } })
    await leave(present.id)
    expect((await admin.delete(`/students/${present.id}`)).body.error.message).toMatch(/so can’t be deleted\.$/)
  })
})

describe.skipIf(!hasDatabase)('student IDs', () => {
  let ctx: TestContext
  let admin: ReturnType<typeof as>
  let classId: string
  const add = (studentNo?: string, more: object = {}) => ({ name: 'Test Pupil', gender: 'male', dateOfBirth: '2013-01-01', classId, ...(studentNo ? { studentNo } : {}), ...more })
  const numberOf = async (studentNo?: string, more?: object) => (await admin.save('student.create', add(studentNo, more))).studentNo as string

  beforeAll(async () => {
    ctx = await setUp()
    admin = as(ctx, (await signUpSchool(ctx, 'Numbers School')).token)
    classId = (await admin.post('/classes', { name: 'JHS 1', level: 'JHS' })).body.id
  })
  afterAll(async () => ctx?.close())

  it('pass over the ones that were typed', async () => {
    const first = await numberOf()
    const [, start, n] = /^(.*-)(\d+)$/.exec(first)!
    const after = (by: number) => start + String(Number(n) + by).padStart(4, '0')
    await numberOf(after(1).toLowerCase()); await numberOf(after(2)); await numberOf(after(4))
    expect([await numberOf(), await numberOf()]).toEqual([after(3), after(5)])
  })

  it('belong to one pupil, also after they left', async () => {
    expect(await numberOf(' adm/1042 ')).toBe('ADM/1042')
    expect(await admin.trySave('student.create', add('ADM/1042'))).toMatchObject({ status: 'rejected', error: { code: 'conflict', message: 'A student with that student ID already exists' } })
    const { id } = await admin.save('student.create', add('ADM/7'))
    await admin.save('student.update', { id, changes: { status: 'withdrawn' } })
    expect(await admin.trySave('student.create', add('adm/7'))).toMatchObject(refused('conflict'))
    // The school's own list can be put in later.
    const other = await admin.save('student.create', add())
    expect(await admin.save('student.update', { id: other.id, changes: { studentNo: 'adm/8' } })).toMatchObject({ studentNo: 'ADM/8' })
    expect(await admin.trySave('student.update', { id: other.id, changes: { studentNo: 'ADM/7' } })).toMatchObject(refused('conflict'))
  })

  it('start with the year they were admitted', async () => {
    expect(await numberOf(undefined, { admittedOn: '2022-09-05' })).toMatch(/-2022-0001$/)
  })
})
