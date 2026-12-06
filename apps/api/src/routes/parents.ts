import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { sql } from 'kysely'
import { z } from 'zod'
import { notFound } from '../lib/errors.js'
import { idParams, imageUrl, optionalText, softDelete, optionalEmail } from '../lib/queries.js'

const parentBody = z.object({
  name: z.string().trim().min(2).max(200),
  phone: z.string().trim().min(5).max(40),
  email: optionalEmail,
  address: optionalText(),
  photoUrl: imageUrl.nullish(),
})

export const parentRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get('/parents', {
    config: { access: 'parents' },
    schema: { querystring: z.object({ q: z.string().trim().max(100).optional() }) },
  }, async (request) =>
    request.withSchool(async (tx) => {
      let query = tx.selectFrom('parents as p')
        .select(['p.id', 'p.name', 'p.phone', 'p.email', 'p.address', 'p.photoUrl'])
        .select((eb) => eb.selectFrom('students as s')
          .select(sql<number>`count(*)::int`.as('n'))
          .whereRef('s.parentId', '=', 'p.id').where('s.deletedAt', 'is', null)
          .as('studentCount'))
        .where('p.deletedAt', 'is', null)
      const q = request.query.q
      if (q) {
        query = query.where((eb) => eb.or([
          eb('p.name', 'ilike', `%${q}%`),
          eb('p.phone', 'ilike', `%${q}%`),
        ]))
      }
      const rows = await query.orderBy('p.name').execute()
      return rows.map((r) => ({ ...r, studentCount: r.studentCount ?? 0 }))
    }))

  app.get('/parents/:id', { config: { access: 'parents' }, schema: { params: idParams } }, async (request) =>
    request.withSchool(async (tx) => {
      const parent = await tx.selectFrom('parents')
        .select(['id', 'name', 'phone', 'email', 'address', 'photoUrl'])
        .where('id', '=', request.params.id).where('deletedAt', 'is', null).executeTakeFirst()
      if (!parent) throw notFound('Parent')
      const students = await tx.selectFrom('students as s')
        .innerJoin('classes as c', 'c.id', 's.classId')
        .select(['s.id', 's.studentNo', 's.name', 's.status', 'c.id as classId', 'c.name as className'])
        .where('s.parentId', '=', parent.id).where('s.deletedAt', 'is', null)
        .orderBy('s.name').execute()
      return { ...parent, students }
    }))

  app.post('/parents', { config: { access: 'parents' }, schema: { body: parentBody } }, async (request, reply) => {
    const created = await request.withSchool(async (tx) => {
      const row = await tx.insertInto('parents').values({ schoolId: request.staff().schoolId, ...request.body })
        .returning(['id', 'name', 'phone', 'email', 'address', 'photoUrl']).executeTakeFirstOrThrow()
      await request.audit(tx, { action: 'parent.create', entity: 'parents', entityId: row.id })
      return row
    })
    return reply.status(201).send(created)
  })

  app.patch('/parents/:id', {
    config: { access: 'parents' },
    schema: { params: idParams, body: parentBody.partial() },
  }, async (request) =>
    request.withSchool(async (tx) => {
      const row = await tx.updateTable('parents').set(request.body)
        .where('id', '=', request.params.id).where('deletedAt', 'is', null)
        .returning(['id', 'name', 'phone', 'email', 'address', 'photoUrl']).executeTakeFirst()
      if (!row) throw notFound('Parent')
      await request.audit(tx, { action: 'parent.update', entity: 'parents', entityId: row.id })
      return row
    }))

  // Children are kept and simply lose the link to this parent.
  app.delete('/parents/:id', { config: { access: 'parents' }, schema: { params: idParams } }, async (request, reply) => {
    await request.withSchool(async (tx) => {
      await softDelete(tx, 'parents', request.params.id, 'Parent')
      await tx.updateTable('students').set({ parentId: null }).where('parentId', '=', request.params.id).execute()
      await request.audit(tx, { action: 'parent.delete', entity: 'parents', entityId: request.params.id })
    })
    return reply.status(204).send()
  })
}
