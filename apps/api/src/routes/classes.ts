import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { sql } from 'kysely'
import { z } from 'zod'
import { conflict, notFound } from '../lib/errors.js'
import { idParams, optionalText, softDelete } from '../lib/queries.js'

const classBody = z.object({
  name: z.string().trim().min(1).max(100),
  level: z.string().trim().min(1).max(100),
  section: optionalText(50),
})

export const classRoutes: FastifyPluginAsyncZod = async (app) => {
  // Readable by all staff: teachers and accountants pick classes too.
  app.get('/classes', async (request) =>
    request.withSchool(async (tx) => {
      const classes = await tx.selectFrom('classes as c')
        .select(['c.id', 'c.name', 'c.level', 'c.section'])
        .select((eb) => eb.selectFrom('students as s')
          .select(sql<number>`count(*)::int`.as('n'))
          .whereRef('s.classId', '=', 'c.id')
          .where('s.deletedAt', 'is', null).where('s.status', '=', 'active')
          .as('studentCount'))
        .where('c.deletedAt', 'is', null)
        .orderBy('c.name').execute()
      const teachers = await tx.selectFrom('staff').select(['id', 'name', 'classId'])
        .where('deletedAt', 'is', null).where('classId', 'is not', null).execute()
      const subjects = await tx.selectFrom('classSubjects as cs')
        .innerJoin('subjects as sub', 'sub.id', 'cs.subjectId')
        .select(['cs.classId', 'sub.id', 'sub.name', 'sub.code'])
        .where('cs.deletedAt', 'is', null).where('sub.deletedAt', 'is', null)
        .orderBy('sub.name').execute()
      return classes.map((c) => ({
        ...c,
        studentCount: c.studentCount ?? 0,
        classTeachers: teachers.filter((t) => t.classId === c.id).map(({ id, name }) => ({ id, name })),
        subjects: subjects.filter((s) => s.classId === c.id).map(({ id, name, code }) => ({ id, name, code })),
      }))
    }))

  app.post('/classes', { config: { access: 'classes' }, schema: { body: classBody } }, async (request, reply) => {
    const created = await request.withSchool(async (tx) => {
      const row = await tx.insertInto('classes')
        .values({ schoolId: request.staff().schoolId, ...request.body })
        .returning(['id', 'name', 'level', 'section']).executeTakeFirstOrThrow()
      await request.audit(tx, { action: 'class.create', entity: 'classes', entityId: row.id, data: request.body })
      return row
    })
    return reply.status(201).send(created)
  })

  app.patch('/classes/:id', {
    config: { access: 'classes' },
    schema: { params: idParams, body: classBody.partial() },
  }, async (request) =>
    request.withSchool(async (tx) => {
      const row = await tx.updateTable('classes').set(request.body)
        .where('id', '=', request.params.id).where('deletedAt', 'is', null)
        .returning(['id', 'name', 'level', 'section']).executeTakeFirst()
      if (!row) throw notFound('Class')
      await request.audit(tx, { action: 'class.update', entity: 'classes', entityId: row.id, data: request.body })
      return row
    }))

  app.delete('/classes/:id', { config: { access: 'classes' }, schema: { params: idParams } }, async (request, reply) => {
    await request.withSchool(async (tx) => {
      const { id } = request.params
      const enrolled = await tx.selectFrom('students').select(sql<number>`count(*)::int`.as('n'))
        .where('classId', '=', id).where('deletedAt', 'is', null).where('status', '=', 'active')
        .executeTakeFirstOrThrow()
      if (enrolled.n > 0) throw conflict(`This class still has ${enrolled.n} active student(s). Move them first.`)
      await softDelete(tx, 'classes', id, 'Class')
      await tx.updateTable('staff').set({ classId: null }).where('classId', '=', id).execute()
      await request.audit(tx, { action: 'class.delete', entity: 'classes', entityId: id })
    })
    return reply.status(204).send()
  })

  // Replace the class's subject list.
  app.put('/classes/:id/subjects', {
    config: { access: 'classes' },
    schema: { params: idParams, body: z.object({ subjectIds: z.array(z.uuid()).max(50) }) },
  }, async (request) =>
    request.withSchool(async (tx) => {
      const classId = request.params.id
      const subjectIds = [...new Set(request.body.subjectIds)]
      const cls = await tx.selectFrom('classes').select('id')
        .where('id', '=', classId).where('deletedAt', 'is', null).executeTakeFirst()
      if (!cls) throw notFound('Class')
      if (subjectIds.length > 0) {
        const found = await tx.selectFrom('subjects').select('id')
          .where('id', 'in', subjectIds).where('deletedAt', 'is', null).execute()
        if (found.length !== subjectIds.length) throw notFound('Subject')
      }

      const current = await tx.selectFrom('classSubjects').select(['id', 'subjectId'])
        .where('classId', '=', classId).where('deletedAt', 'is', null).execute()
      const remove = current.filter((c) => !subjectIds.includes(c.subjectId)).map((c) => c.id)
      const add = subjectIds.filter((s) => !current.some((c) => c.subjectId === s))
      if (remove.length) {
        await tx.updateTable('classSubjects').set({ deletedAt: new Date() }).where('id', 'in', remove).execute()
      }
      if (add.length) {
        await tx.insertInto('classSubjects')
          .values(add.map((subjectId) => ({ schoolId: request.staff().schoolId, classId, subjectId })))
          .execute()
      }
      await request.audit(tx, { action: 'class.subjects', entity: 'classes', entityId: classId, data: { subjectIds } })
      return tx.selectFrom('classSubjects as cs')
        .innerJoin('subjects as s', 's.id', 'cs.subjectId')
        .select(['s.id', 's.name', 's.code'])
        .where('cs.classId', '=', classId).where('cs.deletedAt', 'is', null)
        .orderBy('s.name').execute()
    }))
}
