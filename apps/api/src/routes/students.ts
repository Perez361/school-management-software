import type { Tx } from '@sms/db'
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { z } from 'zod'
import { notFound } from '../lib/errors.js'
import { idParams, imageUrl, isoDate, mustExist, optionalText, softDelete } from '../lib/queries.js'
import { nextNumber, pad } from '../lib/school-setup.js'

const studentBody = z.object({
  name: z.string().trim().min(2).max(200),
  gender: z.string().trim().toLowerCase().pipe(z.enum(['male', 'female'])),
  dateOfBirth: isoDate,
  classId: z.uuid(),
  parentId: z.uuid().nullish(),
  phone: optionalText(40),
  address: optionalText(),
  photoUrl: imageUrl.nullish(),
  admittedOn: isoDate.optional(),
  /** Leave out to get the next number automatically, e.g. ACS-2026-0001. */
  studentNo: z.string().trim().toUpperCase().min(1).max(40).optional(),
})

const STATUSES = ['active', 'graduated', 'transferred', 'withdrawn'] as const

function selectStudents(tx: Tx) {
  return tx.selectFrom('students as s')
    .innerJoin('classes as c', 'c.id', 's.classId')
    .leftJoin('parents as p', (j) => j.onRef('p.id', '=', 's.parentId').on('p.deletedAt', 'is', null))
    .select(['s.id', 's.studentNo', 's.name', 's.gender', 's.dateOfBirth', 's.phone', 's.address',
      's.photoUrl', 's.status', 's.admittedOn', 's.createdAt',
      's.classId', 'c.name as className',
      's.parentId', 'p.name as parentName', 'p.phone as parentPhone', 'p.email as parentEmail'])
    .where('s.deletedAt', 'is', null)
}

export const studentRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get('/students', {
    config: { access: 'students' },
    schema: {
      querystring: z.object({
        classId: z.uuid().optional(),
        parentId: z.uuid().optional(),
        status: z.enum([...STATUSES, 'all']).default('active'),
        q: z.string().trim().max(100).optional(),
      }),
    },
  }, async (request) =>
    request.withSchool(async (tx) => {
      const { classId, parentId, status, q } = request.query
      let query = selectStudents(tx)
      if (classId) query = query.where('s.classId', '=', classId)
      if (parentId) query = query.where('s.parentId', '=', parentId)
      if (status !== 'all') query = query.where('s.status', '=', status)
      if (q) {
        query = query.where((eb) => eb.or([
          eb('s.name', 'ilike', `%${q}%`),
          eb('s.studentNo', 'ilike', `%${q}%`),
        ]))
      }
      return query.orderBy('s.name').execute()
    }))

  app.get('/students/:id', { config: { access: 'students' }, schema: { params: idParams } }, async (request) =>
    request.withSchool(async (tx) => {
      const student = await selectStudents(tx).where('s.id', '=', request.params.id).executeTakeFirst()
      if (!student) throw notFound('Student')
      return student
    }))

  app.post('/students', { config: { access: 'students:write' }, schema: { body: studentBody } }, async (request, reply) => {
    const created = await request.withSchool(async (tx) => {
      const { schoolId } = request.staff()
      const { studentNo, ...fields } = request.body
      await mustExist(tx, 'classes', fields.classId, 'Class')
      if (fields.parentId) await mustExist(tx, 'parents', fields.parentId, 'Parent')
      let number = studentNo
      if (!number) {
        const school = await tx.selectFrom('schools').select('code').where('id', '=', schoolId).executeTakeFirstOrThrow()
        const year = (fields.admittedOn ?? new Date().toISOString()).slice(0, 4)
        number = `${school.code}-${year}-${pad(await nextNumber(tx, schoolId, `student:${year}`), 4)}`
      }
      const row = await tx.insertInto('students').values({ schoolId, studentNo: number, ...fields })
        .returning('id').executeTakeFirstOrThrow()
      await request.audit(tx, { action: 'student.create', entity: 'students', entityId: row.id })
      return selectStudents(tx).where('s.id', '=', row.id).executeTakeFirstOrThrow()
    })
    return reply.status(201).send(created)
  })

  app.patch('/students/:id', {
    config: { access: 'students:write' },
    schema: {
      params: idParams,
      body: studentBody.partial().extend({ status: z.enum(STATUSES).optional() }),
    },
  }, async (request) =>
    request.withSchool(async (tx) => {
      const { classId, parentId } = request.body
      if (classId) await mustExist(tx, 'classes', classId, 'Class')
      if (parentId) await mustExist(tx, 'parents', parentId, 'Parent')
      const row = await tx.updateTable('students').set(request.body)
        .where('id', '=', request.params.id).where('deletedAt', 'is', null)
        .returning('id').executeTakeFirst()
      if (!row) throw notFound('Student')
      await request.audit(tx, { action: 'student.update', entity: 'students', entityId: row.id, data: request.body })
      return selectStudents(tx).where('s.id', '=', row.id).executeTakeFirstOrThrow()
    }))

  app.delete('/students/:id', { config: { access: 'students:write' }, schema: { params: idParams } }, async (request, reply) => {
    await request.withSchool(async (tx) => {
      await softDelete(tx, 'students', request.params.id, 'Student')
      await request.audit(tx, { action: 'student.delete', entity: 'students', entityId: request.params.id })
    })
    return reply.status(204).send()
  })
}
