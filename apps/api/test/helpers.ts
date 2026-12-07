// Test helpers: a real app against the Neon dev branch (DATABASE_URL_UNPOOLED),
// plus throwaway schools that are purged afterwards.
import { randomBytes } from 'node:crypto'
import { createDb, type Database } from '@sms/db'
import { purgeSchool } from '@sms/db/admin'
import { loadEnv } from '@sms/db/env'
import { buildApp, type App } from '../src/app.js'
import { loadConfig } from '../src/config.js'
import type { Paystack } from '../src/lib/paystack.js'

loadEnv()
export const databaseUrl = process.env.DATABASE_URL_UNPOOLED
export const hasDatabase = Boolean(databaseUrl)
/** Webhooks in tests are signed with this (a made-up test key). */
export const TEST_PAYSTACK_KEY = 'sk_test_0123456789abcdef0123456789abcdef'

export interface TestContext {
  app: App
  db: Database
  schools: TestSchool[]
  close(): Promise<void>
}

export interface TestSchool {
  id: string
  code: string
  adminEmail: string
  adminPassword: string
  token: string
  refreshToken: string
}

export async function setUp(options: { authRateLimit?: number; paystack?: Paystack; accessCacheMs?: number } = {}): Promise<TestContext> {
  const config = loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: databaseUrl,
    JWT_ACCESS_SECRET: 'test-access-secret-0123456789-abcdefghij',
    JWT_REFRESH_SECRET: 'test-refresh-secret-0123456789-abcdefghij',
    PAYSTACK_SECRET_KEY: options.paystack ? TEST_PAYSTACK_KEY : undefined,
  })
  const db = createDb({ connectionString: databaseUrl!, max: 4 })
  const app = await buildApp({
    config, db, logger: false,
    authRateLimit: options.authRateLimit ?? 1000,
    paystack: options.paystack ?? null,
    accessCacheMs: options.accessCacheMs,
  })
  const schools: TestSchool[] = []
  return {
    app, db, schools,
    async close() {
      await app.close()
      await db.destroy()
      for (const s of schools) await purgeSchool(databaseUrl!, s.id)
    },
  }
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
  return {
    get: (url: string) => call('GET', url),
    post: (url: string, payload?: unknown) => call('POST', url, payload ?? {}),
    put: (url: string, payload?: unknown) => call('PUT', url, payload ?? {}),
    patch: (url: string, payload?: unknown) => call('PATCH', url, payload ?? {}),
    delete: (url: string) => call('DELETE', url),
  }
}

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
