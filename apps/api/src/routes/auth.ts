import type { Database, Tx } from '@sms/db'
import { can, toAppRole, type Feature } from '@sms/shared/permissions'
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { z } from 'zod'
import type { Config } from '../config.js'
import { limitError, room } from '../lib/billing.js'
import { AppError, badRequest, forbidden, unauthorized } from '../lib/errors.js'
import { burnPasswordCheck, hashPassword, MIN_PASSWORD_LENGTH, verifyPassword } from '../lib/passwords.js'
import { setUpNewSchool } from '../lib/school-setup.js'
import { hashRefreshToken, newRefreshToken, type TokenService } from '../lib/tokens.js'
import { TRIAL } from '../plans.js'

const STAFF_ROLES = ['school_admin', 'teacher', 'accountant'] as const
const ALL_FEATURES: Feature[] = [
  'dashboard', 'students', 'students:write', 'parents', 'staff', 'classes', 'subjects',
  'ca-scores', 'exam-records', 'results', 'attendance', 'billing', 'reports',
  'promotion', 'settings', 'users', 'subscription',
]

const password = z.string().min(MIN_PASSWORD_LENGTH, `Use at least ${MIN_PASSWORD_LENGTH} characters`).max(200)

/** Sent by the desktop app so the school can see (and remove) its computers. */
const deviceInfo = z.object({
  id: z.uuid(),
  name: z.string().trim().min(1).max(100),
  platform: z.string().trim().max(20).default('windows'),
  appVersion: z.string().trim().max(40).optional(),
})
type DeviceInfo = z.infer<typeof deviceInfo>
const schoolCode = z.string().trim().toUpperCase().regex(/^[A-Z0-9]{2,12}$/, '2–12 letters or digits')

export interface AuthRouteOptions {
  db: Database
  tokens: TokenService
  config: Config
  authRateLimit: number
}

interface SignedInUser {
  id: string
  schoolId: string
  role: string
  name: string
  email: string | null
  status: string
  passwordHash: string | null
  schoolCode: string
  schoolName: string
  schoolStatus: string
}

export const authRoutes: FastifyPluginAsyncZod<AuthRouteOptions> = async (app, { db, tokens, config, authRateLimit }) => {
  const limited = { access: 'public' as const, rateLimit: { max: authRateLimit, timeWindow: '1 minute' } }

  /**
   * Records the desktop install signing in (creating it on first sign-in) and
   * returns its id, or null if the device belongs to another school. Refuses
   * devices the school has removed, and new ones beyond the plan's limit.
   */
  async function registerDevice(tx: Tx, user: SignedInUser, device: DeviceInfo | undefined, replaceDeviceId?: string): Promise<string | null> {
    if (!device) return null
    const known = await tx.selectFrom('devices').select('id').where('id', '=', device.id).executeTakeFirst()
    if (!known) await makeRoomForDevice(tx, user, replaceDeviceId)
    const row = await tx.insertInto('devices')
      .values({
        id: device.id, schoolId: user.schoolId, name: device.name, platform: device.platform,
        appVersion: device.appVersion ?? null, activatedBy: user.id, lastSeenAt: new Date(),
      })
      .onConflict((oc) => oc.column('id').doUpdateSet((eb) => ({
        name: eb.ref('excluded.name'),
        appVersion: eb.ref('excluded.appVersion'),
        lastSeenAt: eb.ref('excluded.lastSeenAt'),
      })).where('devices.schoolId', '=', user.schoolId))
      .returning(['id', 'revokedAt'])
      .executeTakeFirst()
    if (!row) return null  // id taken by another school's device: sign in without linking
    if (row.revokedAt) throw forbidden('This computer has been removed from the school. Ask your administrator.')
    return row.id
  }

  /**
   * A computer signing in for the first time takes one of the plan's places.
   * When they are all taken, an admin can give up an old computer in the same
   * sign-in (so a school that replaced its PC is never locked out); everyone
   * else is refused.
   */
  async function makeRoomForDevice(tx: Tx, user: SignedInUser, replaceDeviceId?: string): Promise<void> {
    const r = await room(tx, user.schoolId, 'devices')
    if (!r.full) return
    const isAdmin = user.role === 'school_admin'
    if (isAdmin && replaceDeviceId) {
      const old = await tx.updateTable('devices').set({ revokedAt: new Date() })
        .where('id', '=', replaceDeviceId).where('schoolId', '=', user.schoolId)
        .where('revokedAt', 'is', null).where('deletedAt', 'is', null)
        .returning('id').executeTakeFirst()
      if (old) {
        await tx.updateTable('refreshTokens').set({ revokedAt: new Date() })
          .where('deviceId', '=', old.id).where('revokedAt', 'is', null).execute()
        await tx.insertInto('auditLog').values({
          schoolId: user.schoolId, userId: user.id, action: 'device.revoke', entity: 'devices', entityId: old.id,
          data: JSON.stringify({ reason: 'replaced by a new computer at sign-in' }),
        }).execute()
        return
      }
    }
    const devices = isAdmin
      ? await tx.selectFrom('devices').select(['id', 'name', 'lastSeenAt'])
        .where('schoolId', '=', user.schoolId).where('revokedAt', 'is', null).where('deletedAt', 'is', null)
        .orderBy('lastSeenAt', 'asc').execute()
      : undefined
    throw limitError('devices', r.limit!, r.used, { canReplace: isAdmin, ...(devices ? { devices } : {}) })
  }

  /** Creates a refresh token row and returns the token pair plus profile. */
  async function issueSession(tx: Tx, user: SignedInUser, device?: DeviceInfo, knownDeviceId?: string | null, replaceDeviceId?: string) {
    const deviceId = knownDeviceId !== undefined ? knownDeviceId : await registerDevice(tx, user, device, replaceDeviceId)
    const refreshToken = newRefreshToken()
    await tx.insertInto('refreshTokens').values({
      userId: user.id,
      deviceId,
      tokenHash: hashRefreshToken(refreshToken, config.JWT_REFRESH_SECRET),
      expiresAt: new Date(Date.now() + config.refreshTokenTtlDays * 86_400_000),
    }).execute()
    const accessToken = await tokens.signAccess({ userId: user.id, schoolId: user.schoolId, role: user.role })
    return {
      accessToken,
      accessTokenExpiresIn: config.accessTokenTtlSeconds,
      refreshToken,
      user: profile(user),
      school: { id: user.schoolId, code: user.schoolCode, name: user.schoolName, status: user.schoolStatus },
    }
  }

  function profile(user: Pick<SignedInUser, 'id' | 'name' | 'email' | 'role'>) {
    return {
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
      appRole: toAppRole(user.role),
      features: ALL_FEATURES.filter((f) => can(user.role, f)),
    }
  }

  function assertCanSignIn(user: SignedInUser) {
    if (user.status !== 'active') throw forbidden('This account is disabled. Ask your school administrator.')
    if (user.schoolStatus === 'suspended' || user.schoolStatus === 'closed') {
      throw forbidden('This school’s account is not active. Contact support.')
    }
  }

  const userColumns = (tx: Tx) =>
    tx.selectFrom('users as u')
      .innerJoin('schools as s', 's.id', 'u.schoolId')
      .select([
        'u.id', 's.id as schoolId', 'u.role', 'u.name', 'u.email', 'u.status', 'u.passwordHash',
        's.code as schoolCode', 's.name as schoolName', 's.status as schoolStatus',
      ])
      .where('u.deletedAt', 'is', null)
      .where('s.deletedAt', 'is', null)
      .where('u.role', 'in', STAFF_ROLES)

  // ── Sign up a new school ─────────────────────────────────────────────────
  app.post('/signup', {
    config: limited,
    schema: {
      body: z.object({
        school: z.object({
          name: z.string().trim().min(2).max(200),
          code: schoolCode,
          phone: z.string().trim().max(40).optional(),
          email: z.email().optional(),
          address: z.string().trim().max(500).optional(),
        }),
        admin: z.object({
          name: z.string().trim().min(2).max(200),
          email: z.email(),
          password,
        }),
        device: deviceInfo.optional(),
      }),
    },
  }, async (request, reply) => {
    const { school, admin, device } = request.body
    const passwordHash = await hashPassword(admin.password)
    const trialEndsAt = new Date(Date.now() + TRIAL.days * 86_400_000)
    const session = await db.withBypass(async (tx) => {
      const created = await tx.insertInto('schools').values({
        name: school.name,
        code: school.code,
        phone: school.phone ?? null,
        email: school.email ?? null,
        address: school.address ?? null,
        status: 'trial',
        trialEndsAt,
      }).returning(['id', 'code', 'name', 'status']).executeTakeFirstOrThrow()
      await setUpNewSchool(tx, created.id)
      const trialPlan = await tx.selectFrom('plans').select('id').where('isTrial', '=', true).executeTakeFirstOrThrow()
      await tx.insertInto('subscriptions').values({
        schoolId: created.id, planId: trialPlan.id, status: 'trialing', currentPeriodEnd: trialEndsAt,
      }).execute()
      const user = await tx.insertInto('users').values({
        schoolId: created.id,
        role: 'school_admin',
        name: admin.name,
        email: admin.email.toLowerCase(),
        passwordHash,
      }).returning(['id', 'schoolId', 'role', 'name', 'email', 'status']).executeTakeFirstOrThrow()
      await tx.insertInto('auditLog').values({
        schoolId: created.id, userId: user.id, action: 'school.signup', entity: 'schools', entityId: created.id,
      }).execute()
      return issueSession(tx, {
        ...user, schoolId: created.id, passwordHash, schoolCode: created.code,
        schoolName: created.name, schoolStatus: created.status,
      }, device)
    })
    return reply.status(201).send(session)
  })

  // ── Sign in ──────────────────────────────────────────────────────────────
  // Admins: { email, password } (add schoolCode if the email is used at several schools)
  // Staff:  { schoolCode, staffNo, password }
  app.post('/auth/login', {
    config: limited,
    schema: {
      body: z.object({
        email: z.email().optional(),
        schoolCode: schoolCode.optional(),
        staffNo: z.string().trim().min(1).max(40).optional(),
        password: z.string().min(1).max(200),
        device: deviceInfo.optional(),
        /** Admins only: when every computer place on the plan is taken, remove this one to make room. */
        replaceDeviceId: z.uuid().optional(),
      }).refine((b) => b.email || (b.schoolCode && b.staffNo), {
        message: 'Give your email, or your school code and staff ID',
      }),
    },
  }, async (request) => {
    const { email, schoolCode: code, staffNo, password: given, device, replaceDeviceId } = request.body

    return db.withBypass(async (tx) => {
      let query = userColumns(tx)
      if (email) {
        query = query.where((eb) => eb(eb.fn('lower', ['u.email']), '=', email.toLowerCase()))
        if (code) query = query.where('s.code', '=', code)
      } else {
        query = query
          .innerJoin('staff as st', 'st.userId', 'u.id')
          .where('s.code', '=', code!)
          .where((eb) => eb(eb.fn('upper', ['st.staffNo']), '=', staffNo!.toUpperCase()))
          .where('st.deletedAt', 'is', null)
      }
      const candidates = await query.execute()

      const matches: SignedInUser[] = []
      for (const c of candidates) {
        if (c.passwordHash && await verifyPassword(c.passwordHash, given)) matches.push(c)
      }
      if (candidates.length === 0) await burnPasswordCheck(given)
      if (matches.length === 0) throw unauthorized('Incorrect sign-in details')
      if (matches.length > 1) throw badRequest('This email is used at more than one school. Enter your school code as well.')

      const user = matches[0]
      assertCanSignIn(user)
      await tx.updateTable('users').set({ lastLoginAt: new Date() }).where('id', '=', user.id).execute()
      await tx.insertInto('auditLog').values({
        schoolId: user.schoolId, userId: user.id, action: 'auth.login', entity: 'users', entityId: user.id,
      }).execute()
      return issueSession(tx, user, device, undefined, replaceDeviceId)
    })
  })

  // ── Swap a refresh token for a new pair (rotation) ───────────────────────
  app.post('/auth/refresh', {
    config: limited,
    schema: { body: z.object({ refreshToken: z.string().min(20).max(200) }) },
  }, async (request) => {
    const tokenHash = hashRefreshToken(request.body.refreshToken, config.JWT_REFRESH_SECRET)
    // The transaction returns an outcome instead of throwing, so revoking a
    // reused token is saved even though the request then fails.
    const outcome = await db.withBypass(async (tx) => {
      const row = await tx.selectFrom('refreshTokens')
        .select(['id', 'userId', 'deviceId', 'expiresAt', 'revokedAt'])
        .where('tokenHash', '=', tokenHash)
        .forUpdate()
        .executeTakeFirst()
      if (!row) return { kind: 'invalid' as const }
      if (row.revokedAt) {
        // A token that was already swapped is being used again: assume it was
        // stolen and sign this user out everywhere.
        await tx.updateTable('refreshTokens').set({ revokedAt: new Date() })
          .where('userId', '=', row.userId).where('revokedAt', 'is', null).execute()
        return { kind: 'reused' as const }
      }
      if (row.expiresAt.getTime() < Date.now()) return { kind: 'invalid' as const }

      const user = await userColumns(tx).where('u.id', '=', row.userId).executeTakeFirst()
      if (!user) return { kind: 'invalid' as const }
      assertCanSignIn(user)
      if (row.deviceId) {
        const device = await tx.updateTable('devices').set({ lastSeenAt: new Date() })
          .where('id', '=', row.deviceId).returning('revokedAt').executeTakeFirst()
        if (device?.revokedAt) return { kind: 'invalid' as const }
      }

      const session = await issueSession(tx, user, undefined, row.deviceId)
      const next = await tx.selectFrom('refreshTokens').select('id')
        .where('tokenHash', '=', hashRefreshToken(session.refreshToken, config.JWT_REFRESH_SECRET))
        .executeTakeFirstOrThrow()
      await tx.updateTable('refreshTokens').set({ revokedAt: new Date(), replacedBy: next.id })
        .where('id', '=', row.id).execute()
      return { kind: 'ok' as const, session }
    })
    if (outcome.kind !== 'ok') throw unauthorized('Session expired. Please sign in again.')
    return outcome.session
  })

  // ── Sign out (this device) ───────────────────────────────────────────────
  app.post('/auth/logout', {
    config: { access: 'public' },
    schema: { body: z.object({ refreshToken: z.string().min(20).max(200) }) },
  }, async (request, reply) => {
    const tokenHash = hashRefreshToken(request.body.refreshToken, config.JWT_REFRESH_SECRET)
    await db.withBypass((tx) =>
      tx.updateTable('refreshTokens').set({ revokedAt: new Date() })
        .where('tokenHash', '=', tokenHash).where('revokedAt', 'is', null).execute())
    return reply.status(204).send()
  })

  // ── Who am I ─────────────────────────────────────────────────────────────
  app.get('/me', { config: { lapsed: 'allow' } }, async (request) => {
    const auth = request.staff()
    return request.withSchool(async (tx) => {
      const user = await tx.selectFrom('users')
        .select(['id', 'name', 'email', 'role'])
        .where('id', '=', auth.userId).where('deletedAt', 'is', null)
        .executeTakeFirst()
      if (!user) throw unauthorized()
      const school = await tx.selectFrom('schools')
        .select(['id', 'code', 'name', 'status', 'trialEndsAt'])
        .where('id', '=', auth.schoolId).executeTakeFirstOrThrow()
      return { user: profile(user), school }
    })
  })

  // ── Change my password (signs out other devices) ─────────────────────────
  app.put('/me/password', {
    config: { lapsed: 'allow' },
    schema: { body: z.object({ currentPassword: z.string().min(1).max(200), newPassword: password }) },
  }, async (request, reply) => {
    const auth = request.staff()
    const { currentPassword, newPassword } = request.body
    await request.withSchool(async (tx) => {
      const user = await tx.selectFrom('users').select(['passwordHash'])
        .where('id', '=', auth.userId).executeTakeFirst()
      if (!user?.passwordHash || !await verifyPassword(user.passwordHash, currentPassword)) {
        throw new AppError('validation', 'Your current password is not correct', [{ field: 'currentPassword', message: 'Not correct' }])
      }
      await tx.updateTable('users').set({ passwordHash: await hashPassword(newPassword) })
        .where('id', '=', auth.userId).execute()
      await request.audit(tx, { action: 'user.password_change', entity: 'users', entityId: auth.userId })
    })
    await revokeAllSessions(db, auth.userId)
    return reply.status(204).send()
  })
}

/** Signs a user out of every device (password change, account disabled, role change). */
export async function revokeAllSessions(db: Database, userId: string): Promise<void> {
  await db.withBypass((tx) =>
    tx.updateTable('refreshTokens').set({ revokedAt: new Date() })
      .where('userId', '=', userId).where('revokedAt', 'is', null).execute())
}
