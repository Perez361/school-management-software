// The parents' app (Phase 8): signing in by SMS code, seeing only your own
// children (across schools), published results, report cards, fees and paying
// online, notices (emergencies also by SMS) and push notifications.
import { createHmac, randomInt, randomUUID } from 'node:crypto'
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
    const parentA = (await adminA.save('parent.create', { name: 'Akosua Mensah', phone: local.replace(/(\d{3})(\d{3})(\d{4})/, '$1 $2 $3') })).id
    kofi = (await adminA.save('student.create', { name: 'Kofi Mensah', gender: 'male', dateOfBirth: '2018-02-01', classId: classA, parentId: parentA })).id
    // Someone else's child in the same school.
    const stranger = (await adminA.save('parent.create', { name: 'Yaw Boateng', phone: '0209999999' })).id
    otherChild = (await adminA.save('student.create', { name: 'Esi Boateng', gender: 'female', dateOfBirth: '2016-02-01', classId: otherClass, parentId: stranger })).id

    // The same parent at another school, number written differently.
    const classB = (await adminB.post('/classes', { name: 'JHS 1', level: 'JHS' })).body.id
    const parentB = (await adminB.save('parent.create', { name: 'Akosua Mensah', phone: `+233 ${local.slice(1)}` })).id
    ama = (await adminB.save('student.create', { name: 'Ama Mensah', gender: 'female', dateOfBirth: '2013-05-01', classId: classB, parentId: parentB })).id

    termA = (await adminA.get('/academic-years')).body[0].terms.find((t: { isCurrent: boolean }) => t.isCurrent).id
  })

  afterAll(async () => {
    // The parent account isn't a school's, so it outlives the purged schools: remove it by hand,
    // after them, because the schools' activity logs name it.
    await ctx?.close(() => ctx.db.withBypass((tx) => tx.deleteFrom('users').where('role', '=', 'parent').where('phone', '=', phone).execute()))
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

  it('forgets a phone when the parent signs out on it', async () => {
    const token = 'ExponentPushToken[test-parent-old-phone]'
    const phones = () => ctx.db.withBypass((tx) => tx.selectFrom('pushTokens').select('id').where('token', '=', token).execute())
    expect((await parent.put('/parent/push-token', { token, platform: 'android' })).status).toBe(200)
    expect(await phones()).toHaveLength(1)
    const gone = await ctx.app.inject({ method: 'DELETE', url: '/v1/parent/push-token', headers: { authorization: `Bearer ${parentSession.accessToken}` }, payload: { token } })
    expect(gone.statusCode).toBe(204)
    expect(await phones()).toHaveLength(0)
  })

  it('shows a child’s attendance day by day', async () => {
    const at = `/parent/children/${kofi}/attendance`
    expect((await parent.get(at)).body).toMatchObject({ term: { id: termA }, counts: { totalDays: 0 }, days: [] })
    const register = (date: string, status: string) => adminA.save('attendance.save', { classId: classA, date, termId: termA, records: [{ studentId: kofi, status }] })
    await register('2026-09-08', 'present')
    await register('2026-09-09', 'late')
    expect((await parent.get(at)).body).toMatchObject({
      counts: { totalDays: 2, present: 1, late: 1, absent: 0, excused: 0 }, days: [{ date: '2026-09-09', status: 'late' }, { date: '2026-09-08', status: 'present' }],
    })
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

  it('keeps showing the marks as published until the school publishes again, and tells only the parents of corrected ones', async () => {
    const seen = async () => (await parent.get(`/parent/children/${kofi}/results`)).body
    const publish = async () => {
      const before = push.sent.length
      await adminA.post(`/terms/${termA}/publish-results`)
      await runPendingJobs(ctx.db, storage, { onlySchoolIds: [a.id], push: push.push })
      return push.sent.slice(before).filter((p) => p.tokens.includes('ExponentPushToken[test-parent-device-1]')).map((p) => p.message.title)
    }
    const subjectId = (await adminA.get(`/results?studentId=${kofi}`)).body[0].subjectId
    await adminA.save('result.save', { subjectId, entries: [{ studentId: kofi, exam: 60 }] })
    expect((await adminA.get(`/results?studentId=${kofi}`)).body[0]).toMatchObject({ total: 70, grade: 'B' })
    expect(await seen()).toMatchObject([{ average: 80, results: [{ exam: 80, total: 80, grade: 'A' }] }])
    expect((await parent.get(`/parent/children/${kofi}`)).body.latestResults.average).toBe(80)

    expect(await publish()).toEqual(['Parent School A: results corrected'])
    expect(await seen()).toMatchObject([{ average: 70, results: [{ exam: 60, total: 70, grade: 'B' }] }])
    // Nothing changed since, so nobody is told again.
    expect(await publish()).toEqual([])

    // Hidden while unpublished; the same marks coming back are not news.
    await adminA.post(`/terms/${termA}/unpublish-results`)
    expect(await seen()).toEqual([])
    expect(await publish()).toEqual([])
    expect(await seen()).toHaveLength(1)
  })

  it('lets the parent pay fees online, and tells them when it is received', async () => {
    await adminA.put('/payouts', { kind: 'mobile_money', bankCode: 'MTN', accountNumber: '0241112222', accountName: 'Parent School A' })
    await ctx.db.withBypass((tx) => tx.updateTable('schools').set({ email: 'office@a.example' }).where('id', '=', a.id).execute())
    const invoice = (await adminA.save('invoice.create', { studentId: kofi, lines: [{ description: 'Tuition', amountMinor: 50_000 }] })).id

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
    const theirs = (await adminA.save('invoice.create', { studentId: otherChild, lines: [{ description: 'Tuition', amountMinor: 50_000 }] })).id
    expect((await parent.post(`/parent/invoices/${theirs}/checkout`, {})).status).toBe(404)
  })

  it('shows the parent what is owed and the credit side by side, and where the credit came from', async () => {
    const credit = async () => {
      const { owedMinor, creditMinor } = (await parent.get(`/parent/children/${kofi}`)).body
      const fees = (await parent.get(`/parent/children/${kofi}/fees`)).body
      expect(fees.creditMinor).toBe(creditMinor)
      return { owedMinor, creditMinor, credits: fees.credits }
    }
    expect(await credit()).toEqual({ owedMinor: 0, creditMinor: 0, credits: [] })

    // Paid in cash at the school while the parent is on Paystack's page: part of one bill, all of another.
    const payTwice = async (amountMinor: number, cashMinor: number) => {
      const bill = await adminA.save('invoice.create', { studentId: kofi, lines: [{ description: 'Trip', amountMinor }] })
      const { reference } = (await parent.post(`/parent/invoices/${bill.id}/checkout`, {})).body
      await adminA.save('payment.record', { studentId: kofi, invoiceId: bill.id, amountMinor: cashMinor, method: 'cash' })
      paystack.pay(reference)
      return { bill, answer: (await parent.post(`/parent/checkouts/${reference}/check`)).body }
    }
    const over = await payTwice(10_000, 5_000)
    const twice = await payTwice(3_000, 3_000)
    const books = await adminA.save('invoice.create', { studentId: kofi, lines: [{ description: 'Books', amountMinor: 20_000 }] })

    expect(await credit()).toEqual({
      owedMinor: 20_000, creditMinor: 8_000,
      credits: [
        { amountMinor: 5_000, invoiceNo: over.bill.invoiceNo, receiptNo: over.answer.receiptNo, paidAt: expect.any(String) },
        { amountMinor: 3_000, invoiceNo: null, receiptNo: twice.answer.receiptNo, paidAt: expect.any(String) },
      ],
    })

    // The school uses it on the books: the parent sees which bill it paid, and which payments it came from.
    expect((await adminA.post(`/invoices/${books.id}/credit`, { id: randomUUID(), amountMinor: 8_000 })).status).toBe(200)
    expect(await credit()).toEqual({ owedMinor: 12_000, creditMinor: 0, credits: [] })
    const { invoices } = (await parent.get(`/parent/children/${kofi}/fees`)).body
    const shown = (invoiceNo: string) => invoices.find((i: { invoiceNo: string }) => i.invoiceNo === invoiceNo)
    expect(shown(books.invoiceNo)).toMatchObject({ paidMinor: 8_000, balanceMinor: 12_000, payments: [] })
    expect(shown(books.invoiceNo).credits).toHaveLength(2)
    expect(shown(books.invoiceNo).credits).toContainEqual({ amountMinor: 3_000, receiptNo: twice.answer.receiptNo, usedAt: expect.any(String) })
    expect(shown(books.invoiceNo).credits).toContainEqual({ amountMinor: 5_000, receiptNo: over.answer.receiptNo, usedAt: expect.any(String) })
    expect(shown(over.bill.invoiceNo)).toMatchObject({ paidMinor: 10_000, balanceMinor: 0, credits: [] })
    expect(shown(over.bill.invoiceNo).payments.find((p: { receiptNo: string }) => p.receiptNo === over.answer.receiptNo))
      .toMatchObject({ amountMinor: 10_000, usedOn: [{ invoiceNo: books.invoiceNo, amountMinor: 5_000 }] })
  })

  it('tells the parent when the school records giving money back, and shows it in the app', async () => {
    const trip = await adminA.save('invoice.create', { studentId: kofi, lines: [{ description: 'Museum', amountMinor: 4_000 }] })
    const paid = await adminA.save('payment.record', { studentId: kofi, invoiceId: trip.id, amountMinor: 4_000, method: 'cash' })
    const before = push.sent.length
    const { creditMinor } = (await parent.get(`/parent/children/${kofi}/fees`)).body
    expect((await adminA.post(`/payments/${paid.id}/give-back`, { id: randomUUID(), amountMinor: 1_500, method: 'mobile_money', reason: 'The trip cost less' })).status).toBe(204)
    await expect.poll(() => push.sent.slice(before).map((p) => p.message.title), { timeout: 10_000 }).toContain('Money given back')
    const { body } = push.sent.slice(before).find((p) => p.message.title === 'Money given back')!.message
    expect(body).toContain(`recorded giving you back GH₵ 15.00 by mobile money, paid for Kofi`)
    expect(body).toContain(`(receipt ${paid.receiptNo}). If you did not receive it, contact the school. GH₵ 15.00 is owed on bill ${trip.invoiceNo}.`)

    const fees = (await parent.get(`/parent/children/${kofi}/fees`)).body
    const today = new Date().toISOString().slice(0, 10)
    expect(fees).toMatchObject({ creditMinor, givenBack: [{ amountMinor: 1_500, method: 'mobile_money', givenOn: today, receiptNo: paid.receiptNo }] })
    const shown = fees.invoices.find((i: { invoiceNo: string }) => i.invoiceNo === trip.invoiceNo)
    expect(shown).toMatchObject({ paidMinor: 2_500, balanceMinor: 1_500, payments: [{ amountMinor: 4_000, usedOn: [], givenBack: [{ amountMinor: 1_500, givenOn: today }] }] })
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

    // The answer got lost on the way to the phone: asking again gives the same one.
    const asked = { refreshToken: renewed.json().refreshToken, attempt: 'attempt-0123456789' }
    const lost = await post('/parent/auth/refresh', asked)
    const again = await post('/parent/auth/refresh', asked)
    expect(again.statusCode).toBe(200)
    expect(again.json().refreshToken).toBe(lost.json().refreshToken)
  })

  it('stores only a hash of each sign-in code', async () => {
    await post('/parent/auth/request-code', { phone: local })
    const row = await ctx.db.withBypass((tx) => tx.selectFrom('parentLoginCodes').select('codeHash').where('phone', '=', phone).orderBy('createdAt', 'desc').limit(1).executeTakeFirstOrThrow())
    expect(row.codeHash).not.toContain(lastCode())
    expect(row.codeHash).toBe(createHmac('sha256', 'test-refresh-secret-0123456789-abcdefghij').update(`${phone}:${lastCode()}`).digest('hex'))
    void TEST_PAYSTACK_KEY
  })
})
