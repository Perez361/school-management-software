import type { Database } from '@sms/db'
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { z } from 'zod'
import { notFound } from '../lib/errors.js'
import { idParams, mustExist, optionalText, softDelete, optionalEmail } from '../lib/queries.js'
import { nextNumber, pad } from '../lib/school-setup.js'
import { revokeAllSessions } from './auth.js'

const staffBody = z.object({
  name: z.string().trim().min(2).max(200),
  jobTitle: z.string().trim().min(1).max(100),
  phone: optionalText(40),
  email: optionalEmail,
  subject: optionalText(100),
  classId: z.uuid().nullish(),
  /** Leave out to get the next number automatically (STF-0001, STF-0002 …). */
  staffNo: z.string().trim().toUpperCase().min(1).max(40).optional(),
})

export const staffRoutes: FastifyPluginAsyncZod<{ db: Database }> = async (app, { db }) => {
  app.get('/staff', { config: { access: 'staff' } }, async (request) =>
    request.withSchool((tx) =>
      tx.selectFrom('staff as st')
        .leftJoin('classes as c', (j) => j.onRef('c.id', '=', 'st.classId').on('c.deletedAt', 'is', null))
        .leftJoin('users as u', (j) => j.onRef('u.id', '=', 'st.userId').on('u.deletedAt', 'is', null))
        .select(['st.id', 'st.staffNo', 'st.name', 'st.jobTitle', 'st.phone', 'st.email', 'st.subject',
          'st.classId', 'c.name as className', 'st.userId', 'u.role as loginRole', 'u.status as loginStatus'])
        .where('st.deletedAt', 'is', null)
        .orderBy('st.name').execute()))

  app.post('/staff', { config: { access: 'staff' }, schema: { body: staffBody } }, async (request, reply) => {
    const created = await request.withSchool(async (tx) => {
      const schoolId = request.staff().schoolId
      const { staffNo, ...fields } = request.body
      if (fields.classId) await mustExist(tx, 'classes', fields.classId, 'Class')
      const number = staffNo ?? `STF-${pad(await nextNumber(tx, schoolId, 'staff'), 4)}`
      const row = await tx.insertInto('staff').values({ schoolId, staffNo: number, ...fields })
        .returning(['id', 'staffNo', 'name', 'jobTitle', 'phone', 'email', 'subject', 'classId', 'userId'])
        .executeTakeFirstOrThrow()
      await request.audit(tx, { action: 'staff.create', entity: 'staff', entityId: row.id })
      return row
    })
    return reply.status(201).send(created)
  })

  app.patch('/staff/:id', {
    config: { access: 'staff' },
    schema: { params: idParams, body: staffBody.partial() },
  }, async (request) =>
    request.withSchool(async (tx) => {
      if (request.body.classId) await mustExist(tx, 'classes', request.body.classId, 'Class')
      const row = await tx.updateTable('staff').set(request.body)
        .where('id', '=', request.params.id).where('deletedAt', 'is', null)
        .returning(['id', 'staffNo', 'name', 'jobTitle', 'phone', 'email', 'subject', 'classId', 'userId'])
        .executeTakeFirst()
      if (!row) throw notFound('Staff member')
      await request.audit(tx, { action: 'staff.update', entity: 'staff', entityId: row.id })
      return row
    }))

  // Removing a staff member also disables their login and signs them out.
  app.delete('/staff/:id', { config: { access: 'staff' }, schema: { params: idParams } }, async (request, reply) => {
    const userId = await request.withSchool(async (tx) => {
      const member = await tx.selectFrom('staff').select(['userId'])
        .where('id', '=', request.params.id).where('deletedAt', 'is', null).executeTakeFirst()
      if (!member) throw notFound('Staff member')
      await softDelete(tx, 'staff', request.params.id, 'Staff member')
      if (member.userId) {
        await tx.updateTable('users').set({ status: 'disabled' }).where('id', '=', member.userId).execute()
      }
      await request.audit(tx, { action: 'staff.delete', entity: 'staff', entityId: request.params.id })
      return member.userId
    })
    if (userId) await revokeAllSessions(db, userId)
    return reply.status(204).send()
  })
}
