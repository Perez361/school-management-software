import type { Database, Tx } from '@sms/db'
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
  const refresh = (refreshToken: string, attempt?: string) => ctx.app.inject({ method: 'POST', url: '/v1/auth/refresh', payload: { refreshToken, attempt } })
  const signIn = async () => (await login({ email: school.adminEmail, password: school.adminPassword })).json()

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

  it('gives the same answer again when a renewal is repeated because its answer was lost', async () => {
    const first = await signIn()
    const lost = (await refresh(first.refreshToken, 'attempt-0123456789')).json()
    const again = await refresh(first.refreshToken, 'attempt-0123456789')
    expect(again.statusCode).toBe(200)
    expect(again.json()).toMatchObject({ refreshToken: lost.refreshToken, user: { email: school.adminEmail } })
    expect((await as(ctx, again.json().accessToken).get('/me')).status).toBe(200)

    // Once the new token has been used, a repeat that turns up late gets nothing, and harms nobody.
    const next = await refresh(lost.refreshToken, 'attempt-9876543210')
    expect(next.statusCode).toBe(200)
    expect((await refresh(first.refreshToken, 'attempt-0123456789')).statusCode).toBe(401)
    expect((await refresh(next.json().refreshToken)).statusCode).toBe(200)
  })

  it('takes an old token from anyone but the one who renewed it for a stolen one', async () => {
    const first = await signIn()
    const renewed = (await refresh(first.refreshToken, 'attempt-0123456789')).json()
    expect((await refresh(first.refreshToken, 'attempt-of-the-thief')).statusCode).toBe(401)
    expect((await refresh(renewed.refreshToken)).statusCode).toBe(401)
  })

  it('leaves a new sign-in alone when a computer that was signed out comes back', async () => {
    const teacher = await addStaffLogin(ctx, school, 'teacher')
    const signInTeacher = async (password: string) => (await login({ schoolCode: school.code, staffNo: teacher.staffNo, password })).json()
    const oldComputer = await signInTeacher(teacher.password)
    await as(ctx, teacher.token).put('/me/password', { currentPassword: teacher.password, newPassword: 'a-new-password' })
    const newComputer = await signInTeacher('a-new-password')
    expect((await refresh(oldComputer.refreshToken)).statusCode).toBe(401)
    expect((await refresh(newComputer.refreshToken)).statusCode).toBe(200)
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

  describe('changing your own password', () => {
    /** A teacher signed in on two computers. */
    async function teacherOnTwoComputers() {
      const teacher = await addStaffLogin(ctx, school, 'teacher')
      const signInTeacher = (password: string, device?: object) => login({ schoolCode: school.code, staffNo: teacher.staffNo, password, device })
      const device = { id: crypto.randomUUID(), name: 'Staff room PC' }
      const here = (await signInTeacher(teacher.password, device)).json()
      const elsewhere = (await signInTeacher(teacher.password)).json()
      const change = (currentPassword: string, newPassword: string) => as(ctx, here.accessToken).put('/me/password', { currentPassword, newPassword, device })
      return { teacher, device, here, elsewhere, change, signInTeacher }
    }

    it('stays signed in here, and signs out everywhere else', async () => {
      const { teacher, device, here, elsewhere, change, signInTeacher } = await teacherOnTwoComputers()
      const changed = await change(teacher.password, 'a-new-password')
      expect(changed.status).toBe(200)
      expect(changed.body).toMatchObject({ user: here.user, school: here.school })

      expect((await as(ctx, changed.body.accessToken).get('/me')).status).toBe(200)
      const renewed = await refresh(changed.body.refreshToken)
      expect(renewed.statusCode).toBe(200)
      for (const old of [here, elsewhere]) expect((await refresh(old.refreshToken)).statusCode).toBe(401)
      expect([(await signInTeacher(teacher.password)).statusCode, (await signInTeacher('a-new-password')).statusCode]).toEqual([401, 200])

      // It is still the same computer to the school, which can remove it.
      expect((await as(ctx, school.token).post(`/devices/${device.id}/revoke`)).status).toBe(204)
      expect((await refresh(renewed.json().refreshToken)).statusCode).toBe(401)
    })

    it('changes nothing without the current password, or without a new one', async () => {
      const { teacher, here, elsewhere, change, signInTeacher } = await teacherOnTwoComputers()
      const wrong = await change('not-the-password', 'a-new-password')
      expect([wrong.status, wrong.body.error.message]).toEqual([400, 'Your current password is not correct'])
      const same = await change(teacher.password, teacher.password)
      expect([same.status, same.body.error.details]).toEqual([400, [{ field: 'newPassword', message: 'This is the password you have now' }]])
      expect((await change(teacher.password, 'short')).status).toBe(400)

      expect((await signInTeacher(teacher.password)).statusCode).toBe(200)
      for (const session of [here, elsewhere]) expect((await refresh(session.refreshToken)).statusCode).toBe(200)
    })

    it('answers again when the first answer got lost', async () => {
      const { teacher, change, signInTeacher } = await teacherOnTwoComputers()
      const lost = await change(teacher.password, 'a-new-password')
      const again = await change(teacher.password, 'a-new-password')
      expect(again.status).toBe(200)
      expect((await refresh(again.body.refreshToken)).statusCode).toBe(200)
      expect((await refresh(lost.body.refreshToken)).statusCode).toBe(401)
      expect((await signInTeacher('a-new-password')).statusCode).toBe(200)
    })

    it('is refused for an account that was disabled meanwhile', async () => {
      const { teacher, change } = await teacherOnTwoComputers()
      expect((await as(ctx, school.token).patch(`/users/${teacher.userId}`, { status: 'disabled' })).status).toBe(200)
      expect((await change(teacher.password, 'a-new-password')).status).toBe(403)
    })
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

  it('slows down guessing the current password at a computer left open', async () => {
    const school = await signUpSchool(ctx, 'Guessing School')
    const statuses: number[] = []
    for (let i = 0; i < 4; i++) statuses.push((await as(ctx, school.token).put('/me/password', { currentPassword: `guess-${i}`, newPassword: 'a-new-password' })).status)
    expect(statuses).toEqual([400, 400, 400, 429])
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

    // Nor remove it.
    expect((await as(ctx, other.token).post(`/devices/${device.id}/revoke`)).status).toBe(404)
    expect((await as(ctx, school.token).get('/devices')).body.find((d: { id: string }) => d.id === device.id).revokedAt).toBeNull()
  })
})

describe.skipIf(!hasDatabase)('signing someone else out', () => {
  let ctx: TestContext
  let school: TestSchool
  /** While true, the connection drops as soon as the server wants to sign someone out. */
  let dropped = false
  /** One for all the tests: a trial has room for ten staff logins. */
  let colleague: Awaited<ReturnType<typeof addStaffLogin>>
  beforeAll(async () => {
    const dropping = (tx: Tx) => new Proxy(tx, {
      get(target, key) {
        if (dropped && key === 'updateTable') {
          return (table: 'refreshTokens') => { if (table === 'refreshTokens') throw new Error('Connection terminated unexpectedly'); return target.updateTable(table) }
        }
        const value = Reflect.get(target, key, target)
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
    ctx = await setUp({ wrapDb: (db): Database => ({ ...db, withBypass: (fn) => db.withBypass((tx) => fn(dropping(tx))) }) })
    school = await signUpSchool(ctx, 'Signing Out School')
    colleague = await addStaffLogin(ctx, school, 'teacher')
  })
  afterAll(async () => { dropped = false; await ctx?.close() })

  const signIn = (staffNo: string, password: string, device?: object) =>
    ctx.app.inject({ method: 'POST', url: '/v1/auth/login', payload: { schoolCode: school.code, staffNo, password, device } })
  /** On how many computers someone is still signed in. */
  const signedIn = async (userId: string) => (await ctx.db.withBypass((tx) => tx.selectFrom('refreshTokens').select('id')
    .where('userId', '=', userId).where('revokedAt', 'is', null).execute())).length

  it.each([
    ['their staff record is deleted', async (userId: string) => {
      const staff = (await as(ctx, school.token).get('/staff')).body as { id: string; userId: string | null }[]
      return as(ctx, school.token).delete(`/staff/${staff.find((s) => s.userId === userId)!.id}`)
    }],
    ['their login is deleted', (userId: string) => as(ctx, school.token).delete(`/users/${userId}`)],
    ['their login is disabled', (userId: string) => as(ctx, school.token).patch(`/users/${userId}`, { status: 'disabled' })],
    ['they get another role', (userId: string) => as(ctx, school.token).patch(`/users/${userId}`, { role: 'accountant' })],
    ['an administrator sets their password', (userId: string) => as(ctx, school.token).put(`/users/${userId}/password`, { newPassword: 'a-new-password' })],
  ])('happens everywhere when %s, and to nobody else', async (_, change) => {
    const teacher = await addStaffLogin(ctx, school, 'teacher')
    await signIn(teacher.staffNo, teacher.password)
    expect([await signedIn(teacher.userId), await signedIn(colleague.userId)]).toEqual([2, 1])
    expect((await change(teacher.userId)).status).toBeLessThan(300)
    expect([await signedIn(teacher.userId), await signedIn(colleague.userId)]).toEqual([0, 1])
  })

  it('leaves them signed in when only their name changes', async () => {
    const teacher = await addStaffLogin(ctx, school, 'teacher')
    expect((await as(ctx, school.token).patch(`/users/${teacher.userId}`, { name: 'Yaw Boateng', role: 'teacher' })).status).toBe(200)
    expect(await signedIn(teacher.userId)).toBe(1)
  })

  it('happens to everyone on a computer that is removed, there only', async () => {
    const teacher = await addStaffLogin(ctx, school, 'teacher')
    const device = { id: crypto.randomUUID(), name: 'Staff room PC' }
    for (const person of [teacher, colleague]) expect((await signIn(person.staffNo, person.password, device)).statusCode).toBe(200)
    expect([await signedIn(teacher.userId), await signedIn(colleague.userId)]).toEqual([2, 2])
    expect((await as(ctx, school.token).post(`/devices/${device.id}/revoke`)).status).toBe(204)
    expect([await signedIn(teacher.userId), await signedIn(colleague.userId)]).toEqual([1, 1])
  })

  it('goes together with its reason, or neither happens', async () => {
    const teacher = await addStaffLogin(ctx, school, 'teacher')
    const device = { id: crypto.randomUUID(), name: 'Library PC' }
    await signIn(teacher.staffNo, teacher.password, device)
    const admin = as(ctx, school.token)

    dropped = true
    try {
      expect((await admin.put(`/users/${teacher.userId}/password`, { newPassword: 'a-new-password' })).status).toBe(500)
      expect((await admin.post(`/devices/${device.id}/revoke`)).status).toBe(500)
    } finally { dropped = false }
    expect(await signedIn(teacher.userId)).toBe(2)
    expect((await signIn(teacher.staffNo, teacher.password, device)).statusCode).toBe(200)

    // Pressing the button again does both.
    expect((await admin.put(`/users/${teacher.userId}/password`, { newPassword: 'a-new-password' })).status).toBe(204)
    expect((await admin.post(`/devices/${device.id}/revoke`)).status).toBe(204)
    expect(await signedIn(teacher.userId)).toBe(0)
    expect((await signIn(teacher.staffNo, teacher.password)).statusCode).toBe(401)
  })
})
