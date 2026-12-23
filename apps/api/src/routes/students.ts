import type { Tx } from '@sms/db'
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { z } from 'zod'
import { writeAudit, type Actor } from '../lib/actor.js'
import { assertRoom } from '../lib/billing.js'
import { notFound } from '../lib/errors.js'
import { idParams, imageUrl, isoDate, mustExist, optionalText, softDelete } from '../lib/queries.js'
import { nextNumber, pad } from '../lib/school-setup.js'

export const studentBody = z.object({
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
export const studentChanges = studentBody.partial().extend({ status: z.enum(STATUSES).optional() })

export function selectStudents(tx: Tx) {
  return tx.selectFrom('students as s')
    .innerJoin('classes as c', 'c.id', 's.classId')
    .leftJoin('parents as p', (j) => j.onRef('p.id', '=', 's.parentId').on('p.deletedAt', 'is', null))
    .select(['s.id', 's.studentNo', 's.name', 's.gender', 's.dateOfBirth', 's.phone', 's.address',
      's.photoUrl', 's.status', 's.admittedOn', 's.createdAt',
      's.classId', 'c.name as className',
      's.parentId', 'p.name as parentName', 'p.phone as parentPhone', 'p.email as parentEmail'])
    .where('s.deletedAt', 'is', null)
}

export const findStudent = (tx: Tx, id: string) => selectStudents(tx).where('s.id', '=', id).executeTakeFirst()

/** Adds a student. The desktop chooses the `id`, so sending it twice can't add them twice. */
export async function createStudent(tx: Tx, actor: Actor, input: z.infer<typeof studentBody> & { id?: string }) {
  const { studentNo, id, ...fields } = input
  await mustExist(tx, 'classes', fields.classId, 'Class')
  await assertRoom(tx, actor.schoolId, 'students')
  if (fields.parentId) await mustExist(tx, 'parents', fields.parentId, 'Parent')
  let number = studentNo
  if (!number) {
    const school = await tx.selectFrom('schools').select('code').where('id', '=', actor.schoolId).executeTakeFirstOrThrow()
    const year = (fields.admittedOn ?? new Date().toISOString()).slice(0, 4)
    number = `${school.code}-${year}-${pad(await nextNumber(tx, actor.schoolId, `student:${year}`), 4)}`
  }
  const row = await tx.insertInto('students').values({ ...(id ? { id } : {}), schoolId: actor.schoolId, studentNo: number, ...fields })
    .returning('id').executeTakeFirstOrThrow()
  await writeAudit(tx, actor, { action: 'student.create', entity: 'students', entityId: row.id })
  return selectStudents(tx).where('s.id', '=', row.id).executeTakeFirstOrThrow()
}

export async function updateStudent(tx: Tx, actor: Actor, id: string, changes: z.infer<typeof studentChanges>) {
  const { classId, parentId } = changes
  if (classId) await mustExist(tx, 'classes', classId, 'Class')
  if (changes.status === 'active') {
    const before = await tx.selectFrom('students').select('status').where('id', '=', id).where('deletedAt', 'is', null).executeTakeFirst()
    if (before && before.status !== 'active') await assertRoom(tx, actor.schoolId, 'students')
  }
  if (parentId) await mustExist(tx, 'parents', parentId, 'Parent')
  const row = await tx.updateTable('students').set(changes)
    .where('id', '=', id).where('deletedAt', 'is', null)
    .returning('id').executeTakeFirst()
  if (!row) throw notFound('Student')
  await writeAudit(tx, actor, { action: 'student.update', entity: 'students', entityId: row.id, data: changes })
  return selectStudents(tx).where('s.id', '=', row.id).executeTakeFirstOrThrow()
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
      const student = await findStudent(tx, request.params.id)
      if (!student) throw notFound('Student')
      return student
    }))

  app.post('/students', { config: { access: 'students:write' }, schema: { body: studentBody } }, async (request, reply) => {
    const created = await request.withSchool((tx) => createStudent(tx, request.staff(), request.body))
    return reply.status(201).send(created)
  })

  app.patch('/students/:id', {
    config: { access: 'students:write' },
    schema: { params: idParams, body: studentChanges },
  }, async (request) =>
    request.withSchool((tx) => updateStudent(tx, request.staff(), request.params.id, request.body)))

  app.delete('/students/:id', { config: { access: 'students:write' }, schema: { params: idParams } }, async (request, reply) => {
    await request.withSchool(async (tx) => {
      await softDelete(tx, 'students', request.params.id, 'Student')
      await request.audit(tx, { action: 'student.delete', entity: 'students', entityId: request.params.id })
    })
    return reply.status(204).send()
  })
}
