import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { addStaffLogin, as, hasDatabase, setUp, signUpSchool, type TestContext, type TestSchool } from './helpers.js'

describe.skipIf(!hasDatabase)('sign-up and sign-in', () => {
  let ctx: TestContext
  let school: TestSchool

  beforeAll(async () => {
    ctx = await setUp()
    school = await signUpSchool(ctx, 'Auth Test School')
  })
  afterAll(async () => ctx?.close())

  const login = (payload: object) => ctx.app.inject({ method: 'POST', url: '/v1/auth/login', payload })
  const refresh = (refreshToken: string) => ctx.app.inject({ method: 'POST', url: '/v1/auth/refresh', payload: { refreshToken } })

  it('sets up a new school with a current term and the GES subjects', async () => {
    const api = as(ctx, school.token)
    const info = await api.get('/school')
    expect(info.status).toBe(200)
    expect(info.body).toMatchObject({ code: school.code, status: 'trial' })
    expect(info.body.currentTerm).toMatchObject({ name: expect.stringMatching(/^Term [123]$/) })
    const subjects = await api.get('/subjects')
    expect(subjects.body.map((s: { code: string }) => s.code)).toContain('MATH')
  })

  it('refuses a school code that is already taken', async () => {
    const res = await ctx.app.inject({
      method: 'POST', url: '/v1/signup',
      payload: { school: { name: 'Copycat', code: school.code }, admin: { name: 'X Y', email: 'x@example.test', password: 'long-enough-pw' } },
    })
    expect(res.statusCode).toBe(409)
    expect(res.json().error.message).toMatch(/school code is already taken/)
  })

  it('signs an admin in by email, case-insensitively', async () => {
    const res = await login({ email: school.adminEmail.toUpperCase(), password: school.adminPassword })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toMatchObject({ user: { role: 'school_admin', appRole: 'admin' }, school: { code: school.code } })
    expect(res.json().user.features).toContain('users')
    expect(res.json().user).not.toHaveProperty('passwordHash')
  })

  it('gives the same answer for a wrong password and an unknown email', async () => {
    const wrong = await login({ email: school.adminEmail, password: 'not-the-password' })
    const unknown = await login({ email: 'nobody@example.test', password: 'not-the-password' })
    expect(wrong.statusCode).toBe(401)
    expect(unknown.statusCode).toBe(401)
    expect(wrong.json().error.message).toBe(unknown.json().error.message)
  })

  it('signs a teacher in with school code + staff ID', async () => {
    const teacher = await addStaffLogin(ctx, school, 'teacher')
    const me = await as(ctx, teacher.token).get('/me')
    expect(me.status).toBe(200)
    expect(me.body.user).toMatchObject({ role: 'teacher', appRole: 'teacher' })
    expect(me.body.user.features).not.toContain('users')

    const lower = await login({ schoolCode: school.code.toLowerCase(), staffNo: teacher.staffNo.toLowerCase(), password: teacher.password })
    expect(lower.statusCode).toBe(200)
  })

  it('rotates refresh tokens and signs everyone out if an old one is reused', async () => {
    const first = (await login({ email: school.adminEmail, password: school.adminPassword })).json()
    const second = await refresh(first.refreshToken)
    expect(second.statusCode).toBe(200)
    const secondBody = second.json()
    expect(secondBody.refreshToken).not.toBe(first.refreshToken)

    const reuse = await refresh(first.refreshToken)
    expect(reuse.statusCode).toBe(401)
    // The reuse also revoked the newer token.
    expect((await refresh(secondBody.refreshToken)).statusCode).toBe(401)
  })

  it('signs out one device', async () => {
    const session = (await login({ email: school.adminEmail, password: school.adminPassword })).json()
    const out = await ctx.app.inject({ method: 'POST', url: '/v1/auth/logout', payload: { refreshToken: session.refreshToken } })
    expect(out.statusCode).toBe(204)
    expect((await refresh(session.refreshToken)).statusCode).toBe(401)
  })

  it('blocks disabled accounts and revokes their sessions', async () => {
    const accountant = await addStaffLogin(ctx, school, 'accountant')
    const session = (await login({ schoolCode: school.code, staffNo: accountant.staffNo, password: accountant.password })).json()
    const disabled = await as(ctx, school.token).patch(`/users/${accountant.userId}`, { status: 'disabled' })
    expect(disabled.status).toBe(200)
    expect((await login({ schoolCode: school.code, staffNo: accountant.staffNo, password: accountant.password })).statusCode).toBe(403)
    expect((await refresh(session.refreshToken)).statusCode).toBe(401)
  })

  it('changes a password with the current one, and signs out other devices', async () => {
    const teacher = await addStaffLogin(ctx, school, 'teacher')
    const api = as(ctx, teacher.token)
    expect((await api.put('/me/password', { currentPassword: 'wrong', newPassword: 'a-new-password' })).status).toBe(400)
    expect((await api.put('/me/password', { currentPassword: teacher.password, newPassword: 'a-new-password' })).status).toBe(204)
    expect((await login({ schoolCode: school.code, staffNo: teacher.staffNo, password: teacher.password })).statusCode).toBe(401)
    expect((await login({ schoolCode: school.code, staffNo: teacher.staffNo, password: 'a-new-password' })).statusCode).toBe(200)
  })

  it('keeps at least one admin', async () => {
    const me = await as(ctx, school.token).get('/me')
    const res = await as(ctx, school.token).patch(`/users/${me.body.user.id}`, { role: 'teacher' })
    expect(res.status).toBe(400)
  })

  it('rejects requests without a valid token', async () => {
    expect((await ctx.app.inject({ method: 'GET', url: '/v1/students' })).statusCode).toBe(401)
    expect((await as(ctx, 'not-a-token').get('/students')).status).toBe(401)
  })

  it('validates input with field-level messages', async () => {
    const res = await ctx.app.inject({ method: 'POST', url: '/v1/signup', payload: { school: { name: 'X', code: 'a b' } } })
    expect(res.statusCode).toBe(400)
    expect(res.json().error.code).toBe('validation')
    expect(res.json().error.details.length).toBeGreaterThan(0)
  })
})

describe.skipIf(!hasDatabase)('sign-in rate limit', () => {
  let ctx: TestContext
  beforeAll(async () => { ctx = await setUp({ authRateLimit: 3 }) })
  afterAll(async () => ctx?.close())

  it('slows down repeated sign-in attempts', async () => {
    const statuses: number[] = []
    for (let i = 0; i < 4; i++) {
      const res = await ctx.app.inject({ method: 'POST', url: '/v1/auth/login', payload: { email: 'x@example.test', password: 'whatever' } })
      statuses.push(res.statusCode)
    }
    expect(statuses).toEqual([401, 401, 401, 429])
  })
})

describe.skipIf(!hasDatabase)('computers (devices)', () => {
  let ctx: TestContext
  let school: TestSchool
  beforeAll(async () => {
    ctx = await setUp()
    school = await signUpSchool(ctx, 'Device School')
  })
  afterAll(async () => ctx?.close())

  it('registers a computer at sign-in, and stops it once removed', async () => {
    const device = { id: crypto.randomUUID(), name: 'Office PC', appVersion: '0.2.0' }
    const signIn = () => ctx.app.inject({ method: 'POST', url: '/v1/auth/login', payload: { email: school.adminEmail, password: school.adminPassword, device } })
    const session = (await signIn()).json()
    const admin = as(ctx, school.token)
    const devices = (await admin.get('/devices')).body
    expect(devices).toEqual([expect.objectContaining({ id: device.id, name: 'Office PC', appVersion: '0.2.0', revokedAt: null })])

    expect((await admin.post(`/devices/${device.id}/revoke`)).status).toBe(204)
    const refreshed = await ctx.app.inject({ method: 'POST', url: '/v1/auth/refresh', payload: { refreshToken: session.refreshToken } })
    expect(refreshed.statusCode).toBe(401)
    expect((await signIn()).statusCode).toBe(403)
  })

  it('does not let one school claim another school’s computer id', async () => {
    const other = await signUpSchool(ctx, 'Other School')
    const device = { id: crypto.randomUUID(), name: 'Shared id' }
    await ctx.app.inject({ method: 'POST', url: '/v1/auth/login', payload: { email: school.adminEmail, password: school.adminPassword, device } })
    const res = await ctx.app.inject({ method: 'POST', url: '/v1/auth/login', payload: { email: other.adminEmail, password: other.adminPassword, device } })
    expect(res.statusCode).toBe(200)
    expect((await as(ctx, other.token).get('/devices')).body).toEqual([])
    expect((await as(ctx, school.token).get('/devices')).body.map((d: { id: string }) => d.id)).toContain(device.id)
  })
})
