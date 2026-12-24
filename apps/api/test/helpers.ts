// Test helpers: a real app against the Neon dev branch (DATABASE_URL_UNPOOLED),
// plus throwaway schools that are purged afterwards.
import { randomBytes, randomInt, randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createDb, type Database } from '@sms/db'
import { purgeSchool } from '@sms/db/admin'
import { loadEnv } from '@sms/db/env'
import type { InjectOptions, LightMyRequestResponse } from 'fastify'
import { buildApp, type App } from '../src/app.js'
import { loadConfig } from '../src/config.js'
import type { ErrorCode } from '../src/lib/errors.js'
import type { Push, PushMessage } from '../src/lib/push.js'
import type { Sms } from '../src/lib/sms.js'
import { diskStorage, type FileStorage } from '../src/lib/storage.js'
import type { CheckoutInput, Paystack, PaystackTransaction, SubaccountInput } from '../src/lib/paystack.js'
import { checkAnswer } from './answers.js'

loadEnv()
export const databaseUrl = process.env.DATABASE_URL_UNPOOLED
export const hasDatabase = Boolean(databaseUrl)
/** Webhooks in tests are signed with this (a made-up test key). */
export const TEST_PAYSTACK_KEY = 'sk_test_0123456789abcdef0123456789abcdef'

export interface TestContext {
  app: App
  db: Database
  schools: TestSchool[]
  close(last?: () => Promise<unknown>): Promise<void>
}

export interface TestSchool {
  id: string
  code: string
  adminEmail: string
  adminPassword: string
  token: string
  refreshToken: string
}

/** Every route of the server under test, as "GET /students/:id". Filled by setUp(). */
export const allRoutes = new Set<string>()

export async function setUp(options: { authRateLimit?: number; paystack?: Paystack; accessCacheMs?: number; storage?: FileStorage; push?: Push; sms?: Sms | null; wrapDb?: (db: Database) => Database } = {}): Promise<TestContext> {
  const config = loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: databaseUrl,
    JWT_ACCESS_SECRET: 'test-access-secret-0123456789-abcdefghij',
    JWT_REFRESH_SECRET: 'test-refresh-secret-0123456789-abcdefghij',
    PAYSTACK_SECRET_KEY: options.paystack ? TEST_PAYSTACK_KEY : undefined,
  })
  const db = createDb({ connectionString: databaseUrl!, max: 4 })
  const app = await buildApp({
    config, logger: false,
    // wrapDb: lets a test make the app's database misbehave (ctx.db stays the real one).
    db: options.wrapDb ? options.wrapDb(db) : db,
    authRateLimit: options.authRateLimit ?? 1000,
    paystack: options.paystack ?? null,
    accessCacheMs: options.accessCacheMs,
    // Each run keeps its generated files in a throwaway folder.
    storage: options.storage ?? diskStorage(path.join(tmpdir(), `sms-test-files-${randomBytes(4).toString('hex')}`)),
    // Never the real Expo push service or Arkesel from tests.
    push: options.push ?? fakePush().push,
    sms: options.sms !== undefined ? options.sms : fakeSms().sms,
    onRoute: (method, path) => { if (method !== 'HEAD' && method !== 'OPTIONS') allRoutes.add(`${method} ${path.replace(/^\/v1/, '')}`) },
  })
  checkEveryAnswer(app)
  const schools: TestSchool[] = []
  return {
    app, db, schools,
    /** `last` runs once the schools are gone: for what outlives them, such as a parent's login. */
    async close(last?: () => Promise<unknown>) {
      await app.close()
      for (const s of schools) await purgeSchool(databaseUrl!, s.id)
      await last?.()
      await db.destroy()
    },
  }
}

/** From here on, a test fails when an answer it gets is not as packages/shared/src/answers.ts describes it. */
function checkEveryAnswer(app: Awaited<ReturnType<typeof buildApp>>) {
  const inject = app.inject.bind(app) as (request: InjectOptions) => Promise<LightMyRequestResponse>
  const checked = async (request: InjectOptions) => {
    const res = await inject(request)
    const operations = (request.payload as { operations?: { type: string }[] } | undefined)?.operations
    checkAnswer({
      method: request.method ?? 'GET', url: String(request.url), status: res.statusCode, contentType: String(res.headers['content-type'] ?? ''),
      body: res.body, sent: Array.isArray(operations) ? operations.map((o) => o.type) : [],
    })
    return res
  }
  Object.assign(app, { inject: checked })
}

/** Signs up a new school through the API and returns its admin session. */
export async function signUpSchool(ctx: TestContext, name = 'Test School'): Promise<TestSchool> {
  const code = `T${randomBytes(4).toString('hex').toUpperCase()}`.slice(0, 9)
  const adminEmail = `admin-${code.toLowerCase()}@example.test`
  const adminPassword = 'correct-horse-battery'
  const res = await ctx.app.inject({
    method: 'POST', url: '/v1/signup',
    payload: { school: { name, code }, admin: { name: 'Ama Admin', email: adminEmail, password: adminPassword } },
  })
  if (res.statusCode !== 201) throw new Error(`signup failed: ${res.statusCode} ${res.body}`)
  const body = res.json()
  const school = { id: body.school.id, code, adminEmail, adminPassword, token: body.accessToken, refreshToken: body.refreshToken }
  ctx.schools.push(school)
  return school
}

/** Small client bound to one access token. */
export function as(ctx: TestContext, token: string) {
  const call = async (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: unknown) => {
    const res = await ctx.app.inject({
      method, url: `/v1${url}`,
      headers: { authorization: `Bearer ${token}` },
      ...(payload !== undefined ? { payload: payload as object } : {}),
    })
    const body = res.body ? res.json() : undefined
    return { status: res.statusCode, body }
  }
  const trySave = async (type: string, payload: object) => {
    const { status, body } = await call('POST', '/sync/push', {
      operations: [{ opId: randomUUID(), type, payload: { id: randomUUID(), ...payload }, atForm: true }],
    })
    if (status !== 200) throw new Error(`${type} failed: ${status} ${JSON.stringify(body)}`)
    return body.results[0]
  }
  return {
    /** Saves a change as the desktop does with someone at the form, and returns what was saved. */
    save: async (type: string, payload: object) => {
      const answer = await trySave(type, payload)
      if (answer.status !== 'applied') throw new Error(`${type} was not saved: ${JSON.stringify(answer)}`)
      return answer.result
    },
    /** The same for a change that may be refused: returns the whole answer (see refused()). */
    trySave,
    get: (url: string) => call('GET', url),
    post: (url: string, payload?: unknown) => call('POST', url, payload ?? {}),
    put: (url: string, payload?: unknown) => call('PUT', url, payload ?? {}),
    patch: (url: string, payload?: unknown) => call('PATCH', url, payload ?? {}),
    delete: (url: string) => call('DELETE', url),
  }
}

/** What trySave() answers for a change that was refused. */
export const refused = (code: ErrorCode) => ({ status: 'rejected', error: { code } })

/** Creates a staff member with a login (teacher or accountant) and signs them in by staff ID. */
export async function addStaffLogin(ctx: TestContext, school: TestSchool, role: 'teacher' | 'accountant') {
  const admin = as(ctx, school.token)
  const staff = await admin.post('/staff', { name: `${role} One`, jobTitle: role === 'teacher' ? 'Teacher' : 'Bursar' })
  const password = 'teacher-password-1'
  const user = await admin.post('/users', { name: `${role} One`, role, password, staffId: staff.body.id })
  if (user.status !== 201) throw new Error(`create user failed: ${user.status} ${JSON.stringify(user.body)}`)
  const login = await ctx.app.inject({
    method: 'POST', url: '/v1/auth/login',
    payload: { schoolCode: school.code, staffNo: staff.body.staffNo, password },
  })
  if (login.statusCode !== 200) throw new Error(`staff login failed: ${login.statusCode} ${login.body}`)
  return { staffNo: staff.body.staffNo as string, userId: user.body.id as string, token: login.json().accessToken as string, password }
}

/**
 * Stands in for Paystack: records checkouts and subaccounts, and the
 * test plays the payer with pay().
 */
export function fakePaystack() {
  const started: CheckoutInput[] = []
  const transactions = new Map<string, PaystackTransaction>()
  const subaccounts: (SubaccountInput & { code: string })[] = []
  const banks = {
    bank: [{ name: 'GCB Bank', code: '040100', type: 'ghipss' }, { name: 'Ecobank Ghana', code: '130100', type: 'ghipss' }],
    mobile_money: [{ name: 'MTN Mobile Money', code: 'MTN', type: 'mobile_money' }, { name: 'Telecel Cash', code: 'VOD', type: 'mobile_money' }],
  }
  const client: Paystack = {
    async initialize(input) {
      started.push(input)
      return { authorizationUrl: `https://checkout.paystack.com/${input.reference}` }
    },
    async verify(reference) {
      if (!started.some((s) => s.reference === reference)) return null
      return transactions.get(reference) ?? { reference, status: 'abandoned', amount: 0, currency: 'GHS', channel: null, paidAt: null }
    },
    async listTransactions({ from, to }) {
      const list = [...transactions.values()].filter((t) => t.status === 'success' && t.paidAt && t.paidAt >= from && t.paidAt < to)
      return { transactions: list, pageCount: 1 }
    },
    async listBanks(kind) {
      return banks[kind]
    },
    async createSubaccount(input) {
      const code = `ACCT_test${subaccounts.length + 1}${Math.random().toString(36).slice(2, 8)}`
      subaccounts.push({ ...input, code })
      return { subaccountCode: code, settlementBank: input.bankCode, accountName: 'DEMO SCHOOL ACCOUNT', active: true }
    },
    async updateSubaccount(code, input) {
      const i = subaccounts.findIndex((s) => s.code === code)
      subaccounts[i] = { ...input, code }
      return { subaccountCode: code, settlementBank: input.bankCode, accountName: 'DEMO SCHOOL ACCOUNT', active: true }
    },
  }
  return {
    client,
    started,
    subaccounts,
    transactions,
    /** The payer completes the Paystack page. */
    pay(reference: string, overrides: Partial<PaystackTransaction> = {}): PaystackTransaction {
      const s = started.find((x) => x.reference === reference)!
      const txn: PaystackTransaction = {
        reference, status: 'success', amount: s.amountMinor, currency: s.currency, channel: 'mobile_money', paidAt: new Date(),
        metadata: s.metadata, ...overrides,
      }
      transactions.set(reference, txn)
      return txn
    },
  }
}

/** Records push notifications instead of sending them. */
export function fakePush() {
  const sent: { tokens: string[]; message: PushMessage }[] = []
  const push: Push = {
    async send(tokens, message) {
      sent.push({ tokens, message })
      return { sent: tokens.length, invalid: [] }
    },
  }
  return { push, sent }
}

/**
 * Adds a parent who has the parents' app on one phone, so notifications reach
 * fakePush(). Call remove() at the end: the login outlives the purged school.
 */
export async function addParentWithApp(ctx: TestContext, admin: ReturnType<typeof as>, name: string) {
  const phone = `+23324${String(randomInt(0, 10_000_000)).padStart(7, '0')}`
  const parentId = (await admin.save('parent.create', { name, phone })).id as string
  const userId = await ctx.db.withBypass(async (tx) => {
    const { id } = await tx.insertInto('users').values({ role: 'parent', name, phone }).returning('id').executeTakeFirstOrThrow()
    await tx.updateTable('parents').set({ userId: id }).where('id', '=', parentId).execute()
    await tx.insertInto('pushTokens').values({ userId: id, token: `ExponentPushToken[test-${id}]`, platform: 'android' }).execute()
    return id
  })
  const remove = () => ctx.db.withBypass(async (tx) => {
    await tx.updateTable('parents').set({ userId: null }).where('userId', '=', userId).execute()
    await tx.deleteFrom('users').where('id', '=', userId).execute()
  })
  return { parentId, remove }
}

/** Records text messages instead of sending them. */
export function fakeSms() {
  const sent: { recipients: string[]; message: string }[] = []
  const sms: Sms = {
    kind: 'arkesel',
    async send(recipients, message) {
      sent.push({ recipients, message })
      return { sent: recipients.length, failed: 0 }
    },
  }
  return { sms, sent }
}
