// Parents sign in to the parents' app with their phone number and a 6-digit
// code sent by SMS (Arkesel, D16). No password.
//
// A parent account (users, role 'parent', no school) is created the first time
// a number that some school has on a parent record signs in, and linked to
// every school's parent record with that number, so one account sees all the
// parent's children. Answers never reveal whether a number is on record.
import { createHmac, randomInt, timingSafeEqual } from 'node:crypto'
import type { Database, Tx } from '@sms/db'
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { sql } from 'kysely'
import { z } from 'zod'
import type { Config } from '../config.js'
import { AppError, badRequest, unauthorized } from '../lib/errors.js'
import { ghPhone } from '../lib/phone.js'
import type { Sms } from '../lib/sms.js'
import { hashRefreshToken, newRefreshToken, type TokenService } from '../lib/tokens.js'

export interface ParentAuthRouteOptions {
  db: Database
  tokens: TokenService
  config: Config
  sms: Sms | null
  authRateLimit: number
}

const CODE_MINUTES = 10
const MAX_TRIES = 5
const MAX_CODES_PER_HOUR = 5

const phoneField = z.string().trim().min(9).max(30)

export const parentAuthRoutes: FastifyPluginAsyncZod<ParentAuthRouteOptions> = async (app, { db, tokens, config, sms, authRateLimit }) => {
  const limited = { access: 'public' as const, rateLimit: { max: authRateLimit, timeWindow: '1 minute' } }
  const codeHash = (phone: string, code: string) => createHmac('sha256', config.JWT_REFRESH_SECRET).update(`${phone}:${code}`).digest('hex')

  /** Any school still open that has this number on a parent record. */
  const knownParent = (phone: string) => db.withBypass((tx) => tx.selectFrom('parents as p')
    .innerJoin('schools as s', 's.id', 'p.schoolId')
    .select(['p.name'])
    .where(sql<boolean>`app.gh_phone(p.phone) = ${phone}`)
    .where('p.deletedAt', 'is', null).where('s.deletedAt', 'is', null).where('s.status', 'not in', ['suspended', 'closed'])
    .orderBy('p.createdAt').executeTakeFirst())

  app.post('/parent/auth/request-code', { config: limited, schema: { body: z.object({ phone: phoneField }) } }, async (request) => {
    if (!sms) throw new AppError('unavailable', 'Text messages are not set up on this server yet. Contact the school.')
    const phone = ghPhone(request.body.phone)
    if (!phone) throw badRequest('Enter a Ghana mobile number, e.g. 024 123 4567')
    const answer = { sent: true, message: 'If this number is registered with a school, a code is on its way by SMS.' }

    const recent = await db.withBypass((tx) => tx.selectFrom('parentLoginCodes').select((eb) => eb.fn.countAll<number>().as('n'))
      .where('phone', '=', phone).where('createdAt', '>', new Date(Date.now() - 60 * 60_000)).executeTakeFirstOrThrow())
    if (Number(recent.n) >= MAX_CODES_PER_HOUR) throw new AppError('rate_limited', 'Too many codes asked for this number. Try again in an hour.')
    if (!(await knownParent(phone))) return answer

    const code = String(randomInt(0, 1_000_000)).padStart(6, '0')
    await db.withBypass((tx) => tx.insertInto('parentLoginCodes')
      .values({ phone, codeHash: codeHash(phone, code), expiresAt: new Date(Date.now() + CODE_MINUTES * 60_000) }).execute())
    const result = await sms.send([phone], `${code} is your code to sign in to the parents' app. It expires in ${CODE_MINUTES} minutes. Do not share it.`)
    if (result.sent === 0) throw new AppError('unavailable', 'The code could not be sent. Please try again shortly.')
    return answer
  })

  app.post('/parent/auth/verify', {
    config: limited,
    schema: { body: z.object({ phone: phoneField, code: z.string().trim().regex(/^[0-9]{6}$/, 'The code is 6 digits') }) },
  }, async (request) => {
    const phone = ghPhone(request.body.phone)
    if (!phone) throw badRequest('Enter a Ghana mobile number, e.g. 024 123 4567')
    const wrong = () => badRequest('That code is not right, or it has expired. Ask for a new one.')

    // The outcome is returned (not thrown) so a counted wrong try is saved.
    const outcome = await db.withBypass(async (tx) => {
      const row = await tx.selectFrom('parentLoginCodes').select(['id', 'codeHash', 'attempts'])
        .where('phone', '=', phone).where('consumedAt', 'is', null).where('expiresAt', '>', new Date())
        .orderBy('createdAt', 'desc').limit(1).forUpdate().executeTakeFirst()
      if (!row || row.attempts >= MAX_TRIES) return null
      const given = Buffer.from(codeHash(phone, request.body.code), 'hex')
      if (!timingSafeEqual(given, Buffer.from(row.codeHash, 'hex'))) {
        await tx.updateTable('parentLoginCodes').set({ attempts: row.attempts + 1 }).where('id', '=', row.id).execute()
        return null
      }
      await tx.updateTable('parentLoginCodes').set({ consumedAt: new Date() }).where('id', '=', row.id).execute()

      let user = await tx.selectFrom('users').select(['id', 'name', 'status']).where('role', '=', 'parent').where('phone', '=', phone).executeTakeFirst()
      if (!user) {
        const record = await tx.selectFrom('parents').select('name').where(sql<boolean>`app.gh_phone(phone) = ${phone}`)
          .where('deletedAt', 'is', null).orderBy('createdAt').executeTakeFirst()
        if (!record) return null
        user = await tx.insertInto('users').values({ schoolId: null, role: 'parent', name: record.name, phone })
          .returning(['id', 'name', 'status']).executeTakeFirstOrThrow()
      }
      if (user.status !== 'active') return 'disabled' as const
      await linkParentRecords(tx, user.id, phone)
      return issueParentSession(tx, user)
    })
    if (outcome === 'disabled') throw unauthorized('This parent account is disabled. Contact the school.')
    if (!outcome) throw wrong()
    return outcome
  })

  app.post('/parent/auth/refresh', {
    config: limited,
    schema: { body: z.object({ refreshToken: z.string().min(20).max(200) }) },
  }, async (request) => {
    const tokenHash = hashRefreshToken(request.body.refreshToken, config.JWT_REFRESH_SECRET)
    const outcome = await db.withBypass(async (tx) => {
      const row = await tx.selectFrom('refreshTokens as r').innerJoin('users as u', 'u.id', 'r.userId')
        .select(['r.id', 'r.userId', 'r.expiresAt', 'r.revokedAt', 'u.role', 'u.status', 'u.name', 'u.phone'])
        .where('r.tokenHash', '=', tokenHash).forUpdate(['r']).executeTakeFirst()
      if (!row || row.role !== 'parent') return null
      if (row.revokedAt) {
        // Used twice: treat as stolen and sign this parent out everywhere.
        await tx.updateTable('refreshTokens').set({ revokedAt: new Date() }).where('userId', '=', row.userId).where('revokedAt', 'is', null).execute()
        return null
      }
      if (row.expiresAt.getTime() < Date.now() || row.status !== 'active') return null
      const session = await issueParentSession(tx, { id: row.userId, name: row.name })
      const next = await tx.selectFrom('refreshTokens').select('id')
        .where('tokenHash', '=', hashRefreshToken(session.refreshToken, config.JWT_REFRESH_SECRET)).executeTakeFirstOrThrow()
      await tx.updateTable('refreshTokens').set({ revokedAt: new Date(), replacedBy: next.id }).where('id', '=', row.id).execute()
      return session
    })
    if (!outcome) throw unauthorized('Session expired. Please sign in again.')
    return outcome
  })

  async function issueParentSession(tx: Tx, user: { id: string; name: string }) {
    const refreshToken = newRefreshToken()
    await tx.insertInto('refreshTokens').values({
      userId: user.id, deviceId: null,
      tokenHash: hashRefreshToken(refreshToken, config.JWT_REFRESH_SECRET),
      expiresAt: new Date(Date.now() + config.refreshTokenTtlDays * 86_400_000),
    }).execute()
    const accessToken = await tokens.signAccess({ userId: user.id, schoolId: null, role: 'parent' })
    return { accessToken, accessTokenExpiresIn: config.accessTokenTtlSeconds, refreshToken, parent: { id: user.id, name: user.name } }
  }
}

/** Links every school's parent record with this number to the parent's account (new children appear by themselves). */
export async function linkParentRecords(tx: Tx, userId: string, phone: string): Promise<void> {
  await tx.updateTable('parents').set({ userId })
    .where(sql<boolean>`app.gh_phone(phone) = ${phone}`).where('deletedAt', 'is', null)
    .where((eb) => eb.or([eb('userId', 'is', null), eb('userId', '<>', userId)]))
    .execute()
}
