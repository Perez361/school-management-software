// Schools paying for their plan: trial, limits, paying through Paystack
// (faked here), lapsing into read-only and locked, and being restored.
import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { accessFor, addMonths, syncPlans } from '../src/lib/billing.js'
import { validPaystackSignature, type CheckoutInput, type Paystack, type PaystackTransaction } from '../src/lib/paystack.js'
import { addStaffLogin, as, hasDatabase, setUp, signUpSchool, TEST_PAYSTACK_KEY, type TestContext, type TestSchool } from './helpers.js'

const DAY = 86_400_000

describe('subscription rules', () => {
  const ends = new Date('2027-01-10T00:00:00Z')

  it('gives full access until the end date, read-only for 14 days, then locks', () => {
    const at = (iso: string) => accessFor({ schoolStatus: 'active', endsAt: ends }, new Date(iso)).access
    expect(at('2027-01-09T23:59:59Z')).toBe('full')
    expect(at('2027-01-10T00:00:00Z')).toBe('read_only')
    expect(at('2027-01-23T23:59:59Z')).toBe('read_only')
    expect(at('2027-01-24T00:00:00Z')).toBe('locked')
    expect(accessFor({ schoolStatus: 'active', endsAt: ends }).lockedFrom).toEqual(new Date('2027-01-24T00:00:00Z'))
  })

  it('treats suspended and closed schools as suspended whatever they paid', () => {
    expect(accessFor({ schoolStatus: 'suspended', endsAt: new Date(Date.now() + DAY) }).access).toBe('suspended')
    expect(accessFor({ schoolStatus: 'closed', endsAt: null }).access).toBe('suspended')
  })

  it('adds calendar months, keeping to the end of shorter months', () => {
    expect(addMonths(new Date('2027-01-31T10:00:00Z'), 1)).toEqual(new Date('2027-02-28T10:00:00Z'))
    expect(addMonths(new Date('2028-01-31T10:00:00Z'), 1)).toEqual(new Date('2028-02-29T10:00:00Z'))
    expect(addMonths(new Date('2026-09-07T00:00:00Z'), 4)).toEqual(new Date('2027-01-07T00:00:00Z'))
    expect(addMonths(new Date('2026-11-15T00:00:00Z'), 12)).toEqual(new Date('2027-11-15T00:00:00Z'))
  })

  it('accepts only webhooks signed with the secret key', () => {
    const body = Buffer.from('{"event":"charge.success"}')
    const good = createHmac('sha512', TEST_PAYSTACK_KEY).update(body).digest('hex')
    expect(validPaystackSignature(body, good, TEST_PAYSTACK_KEY)).toBe(true)
    expect(validPaystackSignature(Buffer.from('{"event":"charge.failed"}'), good, TEST_PAYSTACK_KEY)).toBe(false)
    expect(validPaystackSignature(body, createHmac('sha512', 'sk_test_other').update(body).digest('hex'), TEST_PAYSTACK_KEY)).toBe(false)
    expect(validPaystackSignature(body, undefined, TEST_PAYSTACK_KEY)).toBe(false)
    expect(validPaystackSignature(body, 'not-hex', TEST_PAYSTACK_KEY)).toBe(false)
  })

  it('refuses a plans file with mistakes before touching the database', async () => {
    const db = {} as never
    const plan = { code: 'basic', name: 'Basic', priceGhs: 100, interval: 'termly' as const, seatLimit: 5, deviceLimit: 2, studentLimit: 300 }
    await expect(syncPlans(db, [plan, plan])).rejects.toThrow(/used twice/)
    await expect(syncPlans(db, [{ ...plan, priceGhs: 0 }])).rejects.toThrow(/price above 0/)
    await expect(syncPlans(db, [{ ...plan, code: 'trial' }])).rejects.toThrow(/reserved/)
  })
})

/** Stands in for Paystack: records checkouts, and payments are made by the test. */
function fakePaystack() {
  const started: CheckoutInput[] = []
  const transactions = new Map<string, PaystackTransaction>()
  const client: Paystack = {
    async initialize(input) {
      started.push(input)
      return { authorizationUrl: `https://checkout.paystack.com/${input.reference}` }
    },
    async verify(reference) {
      if (!started.some((s) => s.reference === reference)) return null
      return transactions.get(reference) ?? { reference, status: 'abandoned', amount: 0, currency: 'GHS', channel: null, paidAt: null }
    },
  }
  return {
    client,
    started,
    /** The payer completes the Paystack page. */
    pay(reference: string, overrides: Partial<PaystackTransaction> = {}): PaystackTransaction {
      const s = started.find((x) => x.reference === reference)!
      const txn = { reference, status: 'success', amount: s.amountMinor, currency: s.currency, channel: 'mobile_money', paidAt: new Date(), ...overrides }
      transactions.set(reference, txn)
      return txn
    },
  }
}

describe.skipIf(!hasDatabase)('subscriptions and seats', () => {
  const paystack = fakePaystack()
  let ctx: TestContext
  let school: TestSchool
  let admin: ReturnType<typeof as>
  let small: string
  let big: string
  const suffix = randomBytes(3).toString('hex')

  const billing = async () => (await admin.get('/billing')).body
  const setEndsAt = (date: Date) => ctx.db.withBypass((tx) =>
    tx.updateTable('subscriptions').set({ currentPeriodEnd: date }).where('schoolId', '=', school.id).execute())

  /** Admin starts checkout for a plan and the payer completes it; returns the reference. */
  async function buy(planId: string, overrides: Partial<PaystackTransaction> = {}) {
    const checkout = await admin.post('/billing/checkout', { planId })
    expect(checkout.status).toBe(200)
    expect(checkout.body.authorizationUrl).toMatch(/^https:\/\/checkout\.paystack\.com\//)
    paystack.pay(checkout.body.reference, overrides)
    return checkout.body.reference as string
  }

  function webhook(body: unknown, key = TEST_PAYSTACK_KEY) {
    const raw = JSON.stringify(body)
    return ctx.app.inject({
      method: 'POST', url: '/v1/webhooks/paystack', payload: raw,
      headers: { 'content-type': 'application/json', 'x-paystack-signature': createHmac('sha512', key).update(raw).digest('hex') },
    })
  }

  const login = (payload: Record<string, unknown>) => ctx.app.inject({ method: 'POST', url: '/v1/auth/login', payload })
  const device = (name: string) => ({ id: randomUUID(), name, platform: 'windows' })

  beforeAll(async () => {
    ctx = await setUp({ paystack: paystack.client, accessCacheMs: 0 })
    const plans = await ctx.db.withBypass((tx) =>
      tx.insertInto('plans').values([
        { code: `test-${suffix}-small`, name: 'Test Small', priceMinor: 10_000, billingInterval: 'termly', seatLimit: 2, deviceLimit: 1, studentLimit: 2 },
        { code: `test-${suffix}-big`, name: 'Test Big', priceMinor: 25_000, billingInterval: 'termly', seatLimit: 10, deviceLimit: 5, studentLimit: null },
      ]).returning(['id', 'code']).execute())
    small = plans.find((p) => p.code.endsWith('small'))!.id
    big = plans.find((p) => p.code.endsWith('big'))!.id
    school = await signUpSchool(ctx, 'Billing School')
    admin = as(ctx, school.token)
  })

  afterAll(async () => {
    if (!ctx) return
    // Test plans can only go once nothing refers to them.
    await ctx.db.withBypass(async (tx) => {
      const ids = [small, big].filter(Boolean)
      if (ids.length === 0) return
      const trial = await tx.selectFrom('plans').select('id').where('isTrial', '=', true).executeTakeFirstOrThrow()
      await tx.updateTable('subscriptions').set({ planId: trial.id }).where('planId', 'in', ids).execute()
      await tx.deleteFrom('subscriptionPayments').where('planId', 'in', ids).execute()
      await tx.deleteFrom('plans').where('id', 'in', ids).execute()
    })
    await ctx.close()
  })

  it('starts a new school on a 30-day trial', async () => {
    const b = await billing()
    expect(b).toMatchObject({ access: 'full', plan: { isTrial: true, code: 'trial' }, usage: { seats: 1, devices: 0, students: 0 }, paymentsEnabled: true })
    const days = (new Date(b.endsAt).getTime() - Date.now()) / DAY
    expect(days).toBeGreaterThan(29.9)
    expect(days).toBeLessThanOrEqual(30)
  })

  it('lists the plans for sale, and only admins can buy', async () => {
    const plans = (await admin.get('/billing/plans')).body as { id: string; isTrial?: boolean; code: string }[]
    expect(plans.map((p) => p.id)).toEqual(expect.arrayContaining([small, big]))
    expect(plans.some((p) => p.code === 'trial')).toBe(false)

    const teacher = as(ctx, (await addStaffLogin(ctx, school, 'teacher')).token)
    expect((await teacher.get('/billing')).status).toBe(200)
    expect((await teacher.post('/billing/checkout', { planId: small })).status).toBe(403)
    // Back to one seat for the limit tests below.
    const users = (await admin.get('/users')).body as { id: string; role: string }[]
    for (const u of users.filter((x) => x.role !== 'school_admin')) await admin.delete(`/users/${u.id}`)
  })

  it('pays during the trial: the plan applies now and the paid term starts when the trial ends', async () => {
    const trialEnds = new Date((await billing()).endsAt)
    const reference = await buy(small)
    // Not confirmed yet: still on the trial.
    expect((await billing()).plan.isTrial).toBe(true)

    const check = await admin.post(`/billing/payments/${reference}/check`)
    expect(check.body.status).toBe('success')
    expect(check.body.billing.plan).toMatchObject({ id: small, seatLimit: 2 })
    expect(new Date(check.body.billing.endsAt)).toEqual(addMonths(trialEnds, 4))

    const history = (await admin.get('/billing/payments')).body
    expect(history[0]).toMatchObject({ reference, status: 'success', amountMinor: 10_000, channel: 'mobile_money', planName: 'Test Small' })

    // Checking again changes nothing.
    await admin.post(`/billing/payments/${reference}/check`)
    expect(new Date((await billing()).endsAt)).toEqual(addMonths(trialEnds, 4))
  })

  it('refuses staff logins beyond the plan’s seats', async () => {
    const t1 = await addStaffLogin(ctx, school, 'teacher')  // 2 of 2
    const staff = await admin.post('/staff', { name: 'Third Person', jobTitle: 'Teacher' })
    const third = await admin.post('/users', { name: 'Third Person', role: 'teacher', password: 'teacher-password-1', staffId: staff.body.id })
    expect(third.status).toBe(403)
    expect(third.body.error).toMatchObject({ code: 'plan_limit', details: { kind: 'seats', limit: 2, used: 2 } })

    // Disabling a login frees its seat; turning it back on needs a free seat.
    await admin.patch(`/users/${t1.userId}`, { status: 'disabled' })
    const added = await admin.post('/users', { name: 'Third Person', role: 'teacher', password: 'teacher-password-1', staffId: staff.body.id })
    expect(added.status).toBe(201)
    const back = await admin.patch(`/users/${t1.userId}`, { status: 'active' })
    expect(back.body.error?.code).toBe('plan_limit')
  })

  it('refuses active students beyond the plan’s limit, online and from offline changes', async () => {
    const classId = (await admin.post('/classes', { name: 'Basic 1', level: 'Primary 1' })).body.id
    const student = (name: string) => ({ name, gender: 'female', dateOfBirth: '2019-01-01', classId })
    expect((await admin.post('/students', student('One'))).status).toBe(201)
    const two = await admin.post('/students', student('Two'))
    expect(two.status).toBe(201)
    expect((await admin.post('/students', student('Three'))).body.error?.code).toBe('plan_limit')

    const synced = await admin.post('/sync/push', { operations: [{ opId: randomUUID(), type: 'student.create', payload: { id: randomUUID(), ...student('Offline') } }] })
    expect(synced.body.results[0]).toMatchObject({ status: 'rejected', error: { code: 'plan_limit' } })

    // A student who left frees a place; bringing them back needs one.
    await admin.patch(`/students/${two.body.id}`, { status: 'transferred' })
    expect((await admin.post('/students', student('Three'))).status).toBe(201)
    expect((await admin.patch(`/students/${two.body.id}`, { status: 'active' })).body.error?.code).toBe('plan_limit')
  })

  it('limits computers, and lets an admin replace an old one when signing in on a new one', async () => {
    const office = device('Office PC')
    const first = await login({ email: school.adminEmail, password: school.adminPassword, device: office })
    expect(first.statusCode).toBe(200)  // 1 of 1

    // The teacher login added in the seats test.
    const staffUser = ((await admin.get('/users')).body as { role: string; staffNo: string | null; status: string }[])
      .find((u) => u.role === 'teacher' && u.status === 'active')!
    const refused = await login({ schoolCode: school.code, staffNo: staffUser.staffNo, password: 'teacher-password-1', device: device('Staff room PC') })
    expect(refused.statusCode).toBe(403)
    expect(refused.json().error).toMatchObject({ code: 'plan_limit', details: { kind: 'devices', canReplace: false } })

    const laptop = device('New laptop')
    const asked = await login({ email: school.adminEmail, password: school.adminPassword, device: laptop })
    expect(asked.statusCode).toBe(403)
    expect(asked.json().error.details).toMatchObject({ canReplace: true, devices: [expect.objectContaining({ id: office.id, name: 'Office PC' })] })

    const replaced = await login({ email: school.adminEmail, password: school.adminPassword, device: laptop, replaceDeviceId: office.id })
    expect(replaced.statusCode).toBe(200)
    // The old computer is signed out and cannot sign in again.
    const oldRefresh = await ctx.app.inject({ method: 'POST', url: '/v1/auth/refresh', payload: { refreshToken: first.json().refreshToken } })
    expect(oldRefresh.statusCode).toBe(401)
    const devices = (await admin.get('/devices')).body as { id: string; revokedAt: string | null }[]
    expect(devices.find((d) => d.id === office.id)?.revokedAt).not.toBeNull()
  })

  it('upgrades: the bigger plan applies at once and the new term follows the paid one', async () => {
    const before = new Date((await billing()).endsAt)
    const reference = await buy(big)
    await admin.post(`/billing/payments/${reference}/check`)
    const b = await billing()
    expect(b.plan).toMatchObject({ id: big, seatLimit: 10 })
    expect(new Date(b.endsAt)).toEqual(addMonths(before, 4))
  })

  it('goes read-only after the paid period ends: viewing works, changes are paused', async () => {
    await setEndsAt(new Date(Date.now() - DAY))
    expect((await billing()).access).toBe('read_only')
    expect((await admin.get('/classes')).status).toBe(200)
    const change = await admin.post('/classes', { name: 'Basic 2', level: 'Primary 2' })
    expect(change.status).toBe(402)
    expect(change.body.error).toMatchObject({ code: 'subscription_inactive', details: { access: 'read_only' } })
    expect(change.body.error.message).toMatch(/changes are paused/)
    // Offline changes wait on the desktop until it is renewed.
    expect((await admin.post('/sync/push', { operations: [] })).status).toBe(402)
    // Account security and renewing still work.
    expect((await admin.get('/devices')).status).toBe(200)
    expect((await admin.post('/billing/checkout', { planId: big })).status).toBe(200)
  })

  it('locks 14 days after that, keeping only the subscription page and account security', async () => {
    await setEndsAt(new Date(Date.now() - 15 * DAY))
    const locked = await admin.get('/students')
    expect(locked.status).toBe(402)
    expect(locked.body.error).toMatchObject({ code: 'subscription_inactive', details: { access: 'locked' } })
    expect(locked.body.error.message).toMatch(/No data has been deleted/)
    expect((await billing()).access).toBe('locked')
    expect((await admin.get('/me')).status).toBe(200)
    expect((await admin.get('/users')).status).toBe(200)
  })

  it('restores the school when Paystack’s webhook reports the payment; the term starts from the payment', async () => {
    const checkout = await admin.post('/billing/checkout', { planId: big })
    const reference = checkout.body.reference
    const paidAt = new Date()
    const txn = paystack.pay(reference, { paidAt })
    const event = { event: 'charge.success', data: { ...txn, paid_at: paidAt.toISOString(), metadata: { purpose: 'subscription' } } }

    expect((await webhook(event, 'sk_test_wrongkey')).statusCode).toBe(401)
    const delivered = await webhook(event)
    expect(delivered.statusCode).toBe(200)
    const b = await billing()
    expect(b.access).toBe('full')
    expect(new Date(b.endsAt)).toEqual(addMonths(paidAt, 4))
    expect((await admin.get('/students')).status).toBe(200)

    // Paystack resending the same event does not add another term.
    expect((await webhook(event)).statusCode).toBe(200)
    expect(new Date((await billing()).endsAt)).toEqual(addMonths(paidAt, 4))
    // Payments that are not subscription payments are acknowledged and ignored.
    expect((await webhook({ event: 'charge.success', data: { reference: 'someone-else', status: 'success', amount: 100, currency: 'GHS' } })).statusCode).toBe(200)
  })

  it('shows the payer a confirmation page after paying', async () => {
    const reference = await buy(big)
    const page = await ctx.app.inject({ method: 'GET', url: `/v1/billing/return?trxref=${reference}&reference=${reference}` })
    expect(page.statusCode).toBe(200)
    expect(page.headers['content-type']).toMatch(/text\/html/)
    expect(page.body).toContain('Payment received')
    expect((await admin.get('/billing/payments')).body[0]).toMatchObject({ reference, status: 'success' })
  })

  it('does not extend the subscription when less than the price was paid', async () => {
    const before = (await billing()).endsAt
    const reference = await buy(big, { amount: 100 })
    const check = await admin.post(`/billing/payments/${reference}/check`)
    expect(check.body.status).toBe('failed')
    expect((await billing()).endsAt).toBe(before)
  })
})

describe.skipIf(!hasDatabase)('without Paystack set up', () => {
  let ctx: TestContext
  beforeAll(async () => { ctx = await setUp() })
  afterAll(async () => ctx?.close())

  it('says payment is unavailable instead of failing', async () => {
    const school = await signUpSchool(ctx, 'No Paystack School')
    const admin = as(ctx, school.token)
    expect((await admin.get('/billing')).body.paymentsEnabled).toBe(false)
    const res = await admin.post('/billing/checkout', { planId: randomUUID() })
    expect(res.status).toBe(503)
    expect(res.body.error.code).toBe('unavailable')
    const hook = await ctx.app.inject({ method: 'POST', url: '/v1/webhooks/paystack', payload: '{}', headers: { 'content-type': 'application/json' } })
    expect(hook.statusCode).toBe(503)
  })
})
