// Login accounts for staff. Admins sign in by email; other staff by school
// code + staff ID, so their account must be linked to a staff record.
import type { Database, Tx } from '@sms/db'
import { toAppRole } from '@sms/shared/permissions'
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { sql } from 'kysely'
import { z } from 'zod'
import { badRequest, conflict, notFound } from '../lib/errors.js'
import { hashPassword, MIN_PASSWORD_LENGTH } from '../lib/passwords.js'
import { assertRoom } from '../lib/billing.js'
import { idParams, optionalEmail } from '../lib/queries.js'
import { revokeAllSessions } from './auth.js'

const role = z.enum(['school_admin', 'teacher', 'accountant'])
const password = z.string().min(MIN_PASSWORD_LENGTH, `Use at least ${MIN_PASSWORD_LENGTH} characters`).max(200)

async function activeAdminCount(tx: Tx): Promise<number> {
  const row = await tx.selectFrom('users').select(sql<number>`count(*)::int`.as('n'))
    .where('role', '=', 'school_admin').where('status', '=', 'active').where('deletedAt', 'is', null)
    .executeTakeFirstOrThrow()
  return row.n
}

function listUsers(tx: Tx) {
  return tx.selectFrom('users as u')
    .leftJoin('staff as st', (j) => j.onRef('st.userId', '=', 'u.id').on('st.deletedAt', 'is', null))
    .select(['u.id', 'u.name', 'u.email', 'u.role', 'u.status', 'u.lastLoginAt', 'u.createdAt',
      'st.id as staffId', 'st.staffNo'])
    .where('u.deletedAt', 'is', null)
}

export const userRoutes: FastifyPluginAsyncZod<{ db: Database }> = async (app, { db }) => {
  app.get('/users', { config: { access: 'users', lapsed: 'allow' } }, async (request) =>
    request.withSchool(async (tx) => {
      const rows = await listUsers(tx).orderBy('u.name').execute()
      return rows.map((r) => ({ ...r, appRole: toAppRole(r.role) }))
    }))

  app.post('/users', {
    config: { access: 'users' },
    schema: {
      body: z.object({
        name: z.string().trim().min(2).max(200),
        email: optionalEmail,
        role,
        password,
        /** Link to a staff record so they can sign in with school code + staff ID. */
        staffId: z.uuid().nullish(),
      }).refine((b) => b.email || b.staffId, { message: 'Give an email, a staff record, or both' }),
    },
  }, async (request, reply) => {
    const { staffId, password: plain, email, ...fields } = request.body
    const passwordHash = await hashPassword(plain)
    const created = await request.withSchool(async (tx) => {
      await assertRoom(tx, request.staff().schoolId, 'seats')
      if (staffId) {
        const member = await tx.selectFrom('staff').select(['id', 'userId'])
          .where('id', '=', staffId).where('deletedAt', 'is', null).executeTakeFirst()
        if (!member) throw notFound('Staff member')
        if (member.userId) throw conflict('That staff member already has a login')
      }
      const user = await tx.insertInto('users').values({
        schoolId: request.staff().schoolId, ...fields, email: email?.toLowerCase() ?? null, passwordHash,
      }).returning('id').executeTakeFirstOrThrow()
      if (staffId) await tx.updateTable('staff').set({ userId: user.id }).where('id', '=', staffId).execute()
      await request.audit(tx, { action: 'user.create', entity: 'users', entityId: user.id, data: { role: fields.role } })
      return listUsers(tx).where('u.id', '=', user.id).executeTakeFirstOrThrow()
    })
    return reply.status(201).send({ ...created, appRole: toAppRole(created.role) })
  })

  app.patch('/users/:id', {
    config: { access: 'users', lapsed: 'allow' },
    schema: {
      params: idParams,
      body: z.object({
        name: z.string().trim().min(2).max(200).optional(),
        email: optionalEmail,
        role: role.optional(),
        status: z.enum(['active', 'disabled']).optional(),
      }),
    },
  }, async (request) => {
    const { id } = request.params
    const self = request.staff().userId
    const result = await request.withSchool(async (tx) => {
      const before = await tx.selectFrom('users').select(['role', 'status'])
        .where('id', '=', id).where('deletedAt', 'is', null).executeTakeFirst()
      if (!before) throw notFound('User')
      const { email, ...rest } = request.body
      const changes = { ...rest, ...(email !== undefined ? { email: email?.toLowerCase() ?? null } : {}) }
      const losesAdmin = before.role === 'school_admin' && before.status === 'active'
        && ((changes.role && changes.role !== 'school_admin') || changes.status === 'disabled')
      if (losesAdmin && id === self) throw badRequest('You cannot remove your own admin access')
      if (changes.status === 'active' && before.status !== 'active') await assertRoom(tx, request.staff().schoolId, 'seats')
      const user = await tx.updateTable('users').set(changes).where('id', '=', id)
        .returning(['id']).executeTakeFirstOrThrow()
      if (losesAdmin && await activeAdminCount(tx) === 0) throw conflict('The school must keep at least one active admin')
      await request.audit(tx, { action: 'user.update', entity: 'users', entityId: id, data: changes })
      const row = await listUsers(tx).where('u.id', '=', user.id).executeTakeFirstOrThrow()
      const signOut = changes.status === 'disabled' || (changes.role !== undefined && changes.role !== before.role)
      return { row, signOut }
    })
    if (result.signOut) await revokeAllSessions(db, id)
    return { ...result.row, appRole: toAppRole(result.row.role) }
  })

  app.delete('/users/:id', { config: { access: 'users', lapsed: 'allow' }, schema: { params: idParams } }, async (request, reply) => {
    const { id } = request.params
    if (id === request.staff().userId) throw badRequest('You cannot delete your own account')
    await request.withSchool(async (tx) => {
      const user = await tx.updateTable('users').set({ deletedAt: new Date(), status: 'disabled' })
        .where('id', '=', id).where('deletedAt', 'is', null).returning('role').executeTakeFirst()
      if (!user) throw notFound('User')
      if (user.role === 'school_admin' && await activeAdminCount(tx) === 0) {
        throw conflict('The school must keep at least one active admin')
      }
      await tx.updateTable('staff').set({ userId: null }).where('userId', '=', id).execute()
      await request.audit(tx, { action: 'user.delete', entity: 'users', entityId: id })
    })
    await revokeAllSessions(db, id)
    return reply.status(204).send()
  })

  // ── Computers (desktop installs) that have signed in for this school ────

  app.get('/devices', { config: { access: 'users', lapsed: 'allow' } }, async (request) =>
    request.withSchool((tx) =>
      tx.selectFrom('devices as d')
        .leftJoin('users as u', 'u.id', 'd.activatedBy')
        .select(['d.id', 'd.name', 'd.platform', 'd.appVersion', 'd.lastSeenAt', 'd.revokedAt', 'd.createdAt',
          'u.name as activatedByName'])
        .where('d.deletedAt', 'is', null)
        .orderBy('d.lastSeenAt', 'desc').execute()))

  // Removing a computer signs out everyone on it and stops it signing in again.
  app.post('/devices/:id/revoke', { config: { access: 'users', lapsed: 'allow' }, schema: { params: idParams } }, async (request, reply) => {
    await request.withSchool(async (tx) => {
      const device = await tx.updateTable('devices').set({ revokedAt: new Date() })
        .where('id', '=', request.params.id).where('revokedAt', 'is', null).where('deletedAt', 'is', null)
        .returning('id').executeTakeFirst()
      if (!device) throw notFound('Computer')
      await request.audit(tx, { action: 'device.revoke', entity: 'devices', entityId: device.id })
    })
    await db.withBypass((tx) =>
      tx.updateTable('refreshTokens').set({ revokedAt: new Date() })
        .where('deviceId', '=', request.params.id).where('revokedAt', 'is', null).execute())
    return reply.status(204).send()
  })

  // Admin sets a new password for someone (signs them out everywhere).
  app.put('/users/:id/password', {
    config: { access: 'users', lapsed: 'allow' },
    schema: { params: idParams, body: z.object({ newPassword: password }) },
  }, async (request, reply) => {
    const passwordHash = await hashPassword(request.body.newPassword)
    await request.withSchool(async (tx) => {
      const user = await tx.updateTable('users').set({ passwordHash })
        .where('id', '=', request.params.id).where('deletedAt', 'is', null).returning('id').executeTakeFirst()
      if (!user) throw notFound('User')
      await request.audit(tx, { action: 'user.password_reset', entity: 'users', entityId: user.id })
    })
    await revokeAllSessions(db, request.params.id)
    return reply.status(204).send()
  })
}
