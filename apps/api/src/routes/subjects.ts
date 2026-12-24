import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { z } from 'zod'
import { notFound } from '../lib/errors.js'
import { idParams, softDelete } from '../lib/queries.js'

const subjectBody = z.object({
  name: z.string().trim().min(1).max(100),
  code: z.string().trim().toUpperCase().min(1).max(12),
})

export const subjectRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get('/subjects', async (request) =>
    request.withSchool((tx) =>
      tx.selectFrom('subjects').select(['id', 'name', 'code'])
        .where('deletedAt', 'is', null).orderBy('name').execute()))

  app.post('/subjects', { config: { access: 'subjects' }, schema: { body: subjectBody } }, async (request, reply) => {
    const created = await request.withSchool(async (tx) => {
      const row = await tx.insertInto('subjects').values({ schoolId: request.staff().schoolId, ...request.body })
        .returning(['id', 'name', 'code']).executeTakeFirstOrThrow()
      await request.audit(tx, { action: 'subject.create', entity: 'subjects', entityId: row.id, data: request.body })
      return row
    })
    return reply.status(201).send(created)
  })

  app.patch('/subjects/:id', {
    config: { access: 'subjects' },
    schema: { params: idParams, body: subjectBody.partial() },
  }, async (request) =>
    request.withSchool(async (tx) => {
      const before = await tx.selectFrom('subjects').select('name')
        .where('id', '=', request.params.id).where('deletedAt', 'is', null).forUpdate().executeTakeFirst()
      if (!before) throw notFound('Subject')
      const row = await tx.updateTable('subjects').set(request.body).where('id', '=', request.params.id)
        .returning(['id', 'name', 'code']).executeTakeFirstOrThrow()
      // A staff member's subject is kept by name, so whoever teaches it follows.
      if (row.name !== before.name) {
        await tx.updateTable('staff').set({ subject: row.name })
          .where('subject', '=', before.name).where('deletedAt', 'is', null).execute()
      }
      await request.audit(tx, { action: 'subject.update', entity: 'subjects', entityId: row.id, data: request.body })
      return row
    }))

  // Results and CA scores keep pointing at the deleted subject, so old
  // report cards stay correct.
  app.delete('/subjects/:id', { config: { access: 'subjects' }, schema: { params: idParams } }, async (request, reply) => {
    await request.withSchool(async (tx) => {
      await softDelete(tx, 'subjects', request.params.id, 'Subject')
      await tx.updateTable('classSubjects').set({ deletedAt: new Date() })
        .where('subjectId', '=', request.params.id).where('deletedAt', 'is', null).execute()
      await request.audit(tx, { action: 'subject.delete', entity: 'subjects', entityId: request.params.id })
    })
    return reply.status(204).send()
  })
}
