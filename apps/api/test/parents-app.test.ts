// The parents' app (Phase 8): signing in by SMS code, seeing only your own
// children (across schools), published results, report cards, fees and paying
// online, notices (emergencies also by SMS) and push notifications.
import { createHmac, randomInt } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ghPhone } from '../src/lib/phone.js'
import { runPendingJobs } from '../src/lib/report-jobs.js'
import { diskStorage } from '../src/lib/storage.js'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  addStaffLogin, as, fakePaystack, fakePush, fakeSms, hasDatabase, setUp, signUpSchool, TEST_PAYSTACK_KEY,
  type TestContext, type TestSchool,
} from './helpers.js'

describe('Ghana phone numbers', () => {
  it('reads the usual ways of writing a mobile number', () => {
    expect(ghPhone('024 123 4567')).toBe('233241234567')
    expect(ghPhone('+233 24 123 4567')).toBe('233241234567')
    expect(ghPhone('00233241234567')).toBe('233241234567')
    expect(ghPhone('241234567')).toBe('233241234567')
    expect(ghPhone('12345')).toBeNull()
    expect(ghPhone('')).toBeNull()
  })
})

describe.skipIf(!hasDatabase)('parents’ app', () => {
  const storage = diskStorage(mkdtempSync(path.join(tmpdir(), 'sms-parents-')))
  const push = fakePush()
  const sms = fakeSms()
  const paystack = fakePaystack()
  let ctx: TestContext
  let a: TestSchool
  let b: TestSchool
  let adminA: ReturnType<typeof as>
  let parent: ReturnType<typeof as>
  let parentSession: { accessToken: string; refreshToken: string }
  let kofi: string
  let ama: string
  let otherChild: string
  let classA: string
  let termA: string
  // A number no other test or seed uses: 024 + 7 random digits.
  const local = `024${String(randomInt(0, 10_000_000)).padStart(7, '0')}`
  const phone = ghPhone(local)!

  const post = (url: string, payload: unknown) => ctx.app.inject({ method: 'POST', url: `/v1${url}`, payload: payload as object })
  const lastCode = () => /(\d{6})/.exec(sms.sent.at(-1)!.message)![1]

  beforeAll(async () => {
    ctx = await setUp({ storage, push: push.push, sms: sms.sms, paystack: paystack.client, accessCacheMs: 0 })
    a = await signUpSchool(ctx, 'Parent School A')
    b = await signUpSchool(ctx, 'Parent School B')
    adminA = as(ctx, a.token)
    const adminB = as(ctx, b.token)

    classA = (await adminA.post('/classes', { name: 'Primary 3', level: 'Primary' })).body.id
    const otherClass = (await adminA.post('/classes', { name: 'Primary 5', level: 'Primary' })).body.id
    const parentA = (await adminA.post('/parents', { name: 'Akosua Mensah', phone: local.replace(/(\d{3})(\d{3})(\d{4})/, '$1 $2 $3') })).body.id
    kofi = (await adminA.post('/students', { name: 'Kofi Mensah', gender: 'male', dateOfBirth: '2018-02-01', classId: classA, parentId: parentA })).body.id
    // Someone else's child in the same school.
    const stranger = (await adminA.post('/parents', { name: 'Yaw Boateng', phone: '0209999999' })).body.id
    otherChild = (await adminA.post('/students', { name: 'Esi Boateng', gender: 'female', dateOfBirth: '2016-02-01', classId: otherClass, parentId: stranger })).body.id

    // The same parent at another school, number written differently.
    const classB = (await adminB.post('/classes', { name: 'JHS 1', level: 'JHS' })).body.id
    const parentB = (await adminB.post('/parents', { name: 'Akosua Mensah', phone: `+233 ${local.slice(1)}` })).body.id
    ama = (await adminB.post('/students', { name: 'Ama Mensah', gender: 'female', dateOfBirth: '2013-05-01', classId: classB, parentId: parentB })).body.id

    termA = (await adminA.get('/academic-years')).body[0].terms.find((t: { isCurrent: boolean }) => t.isCurrent).id
  })

  afterAll(async () => {
    // The parent account isn't a school's, so it outlives the purged schools: remove it by hand.
    if (ctx) {
      await ctx.db.withBypass(async (tx) => {
        const user = await tx.selectFrom('users').select('id').where('role', '=', 'parent').where('phone', '=', phone).executeTakeFirst()
        if (!user) return
        await tx.updateTable('parents').set({ userId: null }).where('userId', '=', user.id).execute()
        await tx.deleteFrom('users').where('id', '=', user.id).execute()
      })
    }
    await ctx?.close()
  })

  it('texts a code only to numbers a school has, without saying which numbers it knows', async () => {
    const before = sms.sent.length
    const unknown = await post('/parent/auth/request-code', { phone: '0551234098' })
    expect(unknown.statusCode).toBe(200)
    expect(sms.sent.length).toBe(before)
    expect((await post('/parent/auth/request-code', { phone: 'hello' })).statusCode).toBe(400)

    const known = await post('/parent/auth/request-code', { phone: local })
    expect(known.json()).toEqual(unknown.json())
    expect(sms.sent.at(-1)!.recipients).toEqual([phone])
    expect(sms.sent.at(-1)!.message).toMatch(/^\d{6} is your code/)
  })

  it('signs in with the right code only, and the code works once', async () => {
    const code = lastCode()
    const wrong = code === '000000' ? '111111' : '000000'
    expect((await post('/parent/auth/verify', { phone: local, code: wrong })).statusCode).toBe(400)
    const ok = await post('/parent/auth/verify', { phone: `+233${local.slice(1)}`, code })
    expect(ok.statusCode).toBe(200)
    parentSession = ok.json()
    expect(parentSession).toMatchObject({ parent: { name: 'Akosua Mensah' } })
    parent = as(ctx, parentSession.accessToken)
    expect((await post('/parent/auth/verify', { phone: local, code })).statusCode).toBe(400)
  })

  it('shows the parent their children in every school, and nothing else', async () => {
    const me = (await parent.get('/parent/me')).body
    expect(me.parent.phone).toBe(phone)
    expect(me.children.map((c: { name: string }) => c.name).sort()).toEqual(['Ama Mensah', 'Kofi Mensah'])
    expect(me.children.find((c: { id: string }) => c.id === ama).schoolName).toBe('Parent School B')

    expect((await parent.get(`/parent/children/${otherChild}`)).status).toBe(404)
    // Parents can't use staff routes, and staff can't use parent routes.
    expect((await parent.get('/students')).status).toBe(403)
    expect((await adminA.get('/parent/me')).status).toBe(403)
  })

  it('shows results only once the school publishes them, with the report card', async () => {
    await ctx.db.withSchool(a.id, async (tx) => {
      const subject = await tx.selectFrom('subjects').select('id').limit(1).executeTakeFirstOrThrow()
      await tx.insertInto('results').values({ schoolId: a.id, studentId: kofi, subjectId: subject.id, termId: termA, classId: classA, ca: 40, exam: 80, total: 80, grade: 'A' }).execute()
    })
    expect((await parent.get(`/parent/children/${kofi}/results`)).body).toEqual([])

    const pushesBefore = push.sent.length
    await parent.put('/parent/push-token', { token: 'ExponentPushToken[test-parent-device-1]', platform: 'android' })
    await adminA.post(`/terms/${termA}/publish-results`)
    await runPendingJobs(ctx.db, storage, { onlySchoolIds: [a.id], push: push.push })

    const results = (await parent.get(`/parent/children/${kofi}/results`)).body
    expect(results).toHaveLength(1)
    expect(results[0]).toMatchObject({ termId: termA, position: 1, hasReportCard: true, results: [{ ca: 40, exam: 80, total: 80, grade: 'A' }] })
    const pdf = await ctx.app.inject({ method: 'GET', url: `/v1/parent/children/${kofi}/report-cards/${termA}`, headers: { authorization: `Bearer ${parentSession.accessToken}` } })
    expect(pdf.statusCode).toBe(200)
    expect(pdf.rawPayload.subarray(0, 5).toString()).toBe('%PDF-')
    // A short-lived link opens it without signing in (for the phone's PDF viewer); a tampered one doesn't.
    const link = (await parent.post(`/parent/children/${kofi}/report-cards/${termA}/link`)).body
    const viaLink = await ctx.app.inject({ method: 'GET', url: link.url.replace(/^https?:\/\/[^/]+/, '') })
    expect(viaLink.statusCode).toBe(200)
    expect(viaLink.rawPayload.subarray(0, 5).toString()).toBe('%PDF-')
    const tampered = link.url.replace(kofi, otherChild).replace(/^https?:\/\/[^/]+/, '')
    expect((await ctx.app.inject({ method: 'GET', url: tampered })).statusCode).toBe(404)
    expect((await parent.post(`/parent/children/${otherChild}/report-cards/${termA}/link`)).status).toBe(404)
    // "Results are out" reached the parent's phone.
    expect(push.sent.slice(pushesBefore).some((p) => p.tokens.includes('ExponentPushToken[test-parent-device-1]') && /results are out/.test(p.message.title))).toBe(true)

    const overview = (await parent.get(`/parent/children/${kofi}`)).body
    expect(overview.latestResults).toMatchObject({ termId: termA, position: 1 })
  })

  it('lets the parent pay fees online, and tells them when it is received', async () => {
    await adminA.put('/payouts', { kind: 'mobile_money', bankCode: 'MTN', accountNumber: '0241112222', accountName: 'Parent School A' })
    await ctx.db.withBypass((tx) => tx.updateTable('schools').set({ email: 'office@a.example' }).where('id', '=', a.id).execute())
    const invoice = (await adminA.post('/invoices', { studentId: kofi, lines: [{ description: 'Tuition', amountMinor: 50_000 }] })).body.id

    const fees = (await parent.get(`/parent/children/${kofi}/fees`)).body
    expect(fees.onlinePayments).toBe(true)
    expect(fees.invoices[0]).toMatchObject({ id: invoice, balanceMinor: 50_000 })

    const checkout = await parent.post(`/parent/invoices/${invoice}/checkout`, {})
    expect(checkout.status).toBe(200)
    expect(checkout.body.chargedMinor).toBe(50_996)
    // Paystack sends the parent back to a page that hands over to the app.
    expect(paystack.started.at(-1)!.callbackUrl).toMatch(/\/v1\/fees\/return\?to=app$/)
    const back = await ctx.app.inject({ method: 'GET', url: `/v1/fees/return?to=app&reference=${checkout.body.reference}` })
    expect(back.body).toContain(`schoolparents://payment?reference=${checkout.body.reference}`)
    paystack.pay(checkout.body.reference)
    const pushesBefore = push.sent.length
    const check = await parent.post(`/parent/checkouts/${checkout.body.reference}/check`)
    expect(check.body.status).toBe('success')
    // The notice is sent just after answering.
    await expect.poll(() => push.sent.slice(pushesBefore).some((p) => /Payment received/.test(p.message.title) && /GH₵ 500.00/.test(p.message.body)), { timeout: 10_000 }).toBe(true)
    expect((await parent.get(`/parent/children/${kofi}/fees`)).body.invoices[0].balanceMinor).toBe(0)

    // Not someone else's invoice.
    const theirs = (await adminA.post('/invoices', { studentId: otherChild, lines: [{ description: 'Tuition', amountMinor: 50_000 }] })).body.id
    expect((await parent.post(`/parent/invoices/${theirs}/checkout`, {})).status).toBe(404)
  })

  it('delivers notices: whole school or one class, emergencies also by SMS (administrators only)', async () => {
    const teacher = as(ctx, (await addStaffLogin(ctx, a, 'teacher')).token)
    expect((await teacher.post('/notices', { kind: 'general', title: 'Hi', body: 'Hello' })).status).toBe(403)

    const smsBefore = sms.sent.length
    const pta = await adminA.post('/notices', { kind: 'pta', title: 'PTA meeting', body: 'Saturday at 10am in the hall.' })
    expect(pta.status).toBe(201)
    expect(pta.body.pushSent).toBeGreaterThanOrEqual(1)
    expect(sms.sent.length).toBe(smsBefore) // not an emergency: no SMS

    const emergency = await adminA.post('/notices', { kind: 'emergency', title: 'School closed today', body: 'Flooding on the road. Pupils should stay home.' })
    expect(emergency.body.smsSent).toBe(2) // both parents in the school, once each
    expect(sms.sent.at(-1)!.recipients).toContain(phone)
    expect(sms.sent.at(-1)!.message).toMatch(/^EMERGENCY from Parent School A: School closed today/)

    const otherClassId = (await adminA.get('/classes')).body.find((c: { name: string }) => c.name === 'Primary 5').id
    await adminA.post('/notices', { kind: 'event', title: 'Primary 5 trip', body: 'Trip to the zoo.', classId: otherClassId })

    const notices = (await parent.get('/parent/notices')).body.map((n: { title: string }) => n.title)
    expect(notices).toEqual(expect.arrayContaining(['PTA meeting', 'School closed today']))
    expect(notices).not.toContain('Primary 5 trip') // not the parent's child's class
    expect((await adminA.get('/notices')).body.length).toBe(3)
  })

  it('renews a parent’s session, and only a parent’s', async () => {
    const renewed = await post('/parent/auth/refresh', { refreshToken: parentSession.refreshToken })
    expect(renewed.statusCode).toBe(200)
    expect((await post('/parent/auth/refresh', { refreshToken: a.refreshToken })).statusCode).toBe(401)
    expect((await post('/auth/refresh', { refreshToken: renewed.json().refreshToken })).statusCode).toBe(401)
  })

  it('stores only a hash of each sign-in code', async () => {
    await post('/parent/auth/request-code', { phone: local })
    const row = await ctx.db.withBypass((tx) => tx.selectFrom('parentLoginCodes').select('codeHash').where('phone', '=', phone).orderBy('createdAt', 'desc').limit(1).executeTakeFirstOrThrow())
    expect(row.codeHash).not.toContain(lastCode())
    expect(row.codeHash).toBe(createHmac('sha256', 'test-refresh-secret-0123456789-abcdefghij').update(`${phone}:${lastCode()}`).digest('hex'))
    void TEST_PAYSTACK_KEY
  })
})
