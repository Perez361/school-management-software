import type { Tx } from '@sms/db'
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { sql } from 'kysely'
import { LIMITS } from '@sms/shared/people'
import { z } from 'zod'
import { writeAudit, type Actor } from '../lib/actor.js'
import { assertRoom } from '../lib/billing.js'
import { badRequest, conflict, notFound } from '../lib/errors.js'
import { idParams, imageUrl, isoDate, mustExist, optionalText, personName, softDelete } from '../lib/queries.js'
import { nextNumber, pad } from '../lib/school-setup.js'

export const studentBody = z.object({
  name: personName,
  gender: z.string().trim().toLowerCase().pipe(z.enum(['male', 'female'])),
  dateOfBirth: isoDate,
  classId: z.uuid(),
  parentId: z.uuid().nullish(),
  phone: optionalText(LIMITS.phone.max),
  address: optionalText(LIMITS.address.max),
  photoUrl: imageUrl.nullish(),
  admittedOn: isoDate.optional(),
  /** Leave out to get the next free number, e.g. ACS-2026-0001. */
  studentNo: z.string().trim().toUpperCase().min(1).max(LIMITS.studentNo.max).optional(),
})

const STATUSES = ['active', 'graduated', 'transferred', 'withdrawn'] as const
export const studentChanges = studentBody.partial().extend({
  /** Anything but active: they left. Active again brings them back, and clears the two below. */
  status: z.enum(STATUSES).optional(),
  /** Today unless given. */
  leftOn: isoDate.nullish(),
  leavingNote: optionalText(LIMITS.leavingNote.max),
})

/** Ghana's time is UTC, so its days are UTC days. */
const today = () => new Date().toISOString().slice(0, 10)

export function selectStudents(tx: Tx) {
  return tx.selectFrom('students as s')
    .innerJoin('classes as c', 'c.id', 's.classId')
    .leftJoin('parents as p', (j) => j.onRef('p.id', '=', 's.parentId').on('p.deletedAt', 'is', null))
    .select(['s.id', 's.studentNo', 's.name', 's.gender', 's.dateOfBirth', 's.phone', 's.address',
      's.photoUrl', 's.status', 's.admittedOn', 's.leftOn', 's.leavingNote', 's.createdAt',
      's.classId', 'c.name as className',
      's.parentId', 'p.name as parentName', 'p.phone as parentPhone', 'p.email as parentEmail'])
    .where('s.deletedAt', 'is', null)
}

export const findStudent = (tx: Tx, id: string) => selectStudents(tx).where('s.id', '=', id).executeTakeFirst()

/**
 * The next automatic number that nobody has. A number may have been typed for
 * someone (the school's own list), so those are passed over.
 */
async function nextStudentNo(tx: Tx, schoolId: string, year: string): Promise<string> {
  const { code } = await tx.selectFrom('schools').select('code').where('id', '=', schoolId).executeTakeFirstOrThrow()
  for (;;) {
    const studentNo = `${code}-${year}-${pad(await nextNumber(tx, schoolId, `student:${year}`), 4)}`
    const holder = await tx.selectFrom('students').select('id')
      .where(sql`upper(student_no)`, '=', studentNo.toUpperCase()).where('deletedAt', 'is', null).executeTakeFirst()
    if (!holder) return studentNo
  }
}

/** Adds a student. The desktop chooses the `id`, so sending it twice can't add them twice. */
export async function createStudent(tx: Tx, actor: Actor, input: z.infer<typeof studentBody> & { id: string }) {
  const { studentNo, ...fields } = input
  await mustExist(tx, 'classes', fields.classId, 'Class')
  await assertRoom(tx, actor.schoolId, 'students')
  if (fields.parentId) await mustExist(tx, 'parents', fields.parentId, 'Parent')
  const number = studentNo ?? await nextStudentNo(tx, actor.schoolId, (fields.admittedOn ?? today()).slice(0, 4))
  const row = await tx.insertInto('students').values({ ...fields, schoolId: actor.schoolId, studentNo: number })
    .returning('id').executeTakeFirstOrThrow()
  await writeAudit(tx, actor, { action: 'student.create', entity: 'students', entityId: row.id })
  return selectStudents(tx).where('s.id', '=', row.id).executeTakeFirstOrThrow()
}

export async function updateStudent(tx: Tx, actor: Actor, id: string, changes: z.infer<typeof studentChanges>) {
  const { classId, parentId } = changes
  const before = await tx.selectFrom('students').select(['status', 'leftOn', 'leavingNote'])
    .where('id', '=', id).where('deletedAt', 'is', null).forUpdate().executeTakeFirst()
  if (!before) throw notFound('Student')
  const status = changes.status ?? before.status
  if (status === 'active' && before.status !== 'active') await assertRoom(tx, actor.schoolId, 'students')
  if (classId) await mustExist(tx, 'classes', classId, 'Class')
  if (parentId) await mustExist(tx, 'parents', parentId, 'Parent')
  if (changes.leftOn && changes.leftOn > today()) throw badRequest('The day they left has not happened yet')
  // Whoever is at the school has no leaving day; whoever leaves has one.
  const leaving = status === 'active' ? { leftOn: null, leavingNote: null }
    : before.status === 'active' ? { leftOn: changes.leftOn ?? today() } : {}
  await tx.updateTable('students').set({ ...changes, ...leaving }).where('id', '=', id).execute()
  await writeAudit(tx, actor, {
    action: 'student.update', entity: 'students', entityId: id,
    data: status === before.status ? changes : { ...changes, ...leaving, was: before },
  })
  return selectStudents(tx).where('s.id', '=', id).executeTakeFirstOrThrow()
}

/** What is kept about a pupil besides their own details, in words. Voided bills and reversed payments don't count: they were mistakes. */
async function recordsOf(tx: Tx, studentId: string): Promise<string[]> {
  const has = (from: ReturnType<typeof sql>) => sql<boolean>`exists (${from})`
  const { bills, payments, marks, attendance } = await tx.selectNoFrom([
    has(sql`select 1 from student_invoices where student_id = ${studentId} and status <> 'void' and deleted_at is null`).as('bills'),
    has(sql`select 1 from payments where student_id = ${studentId} and status <> 'reversed' and deleted_at is null`).as('payments'),
    has(sql`select 1 from results where student_id = ${studentId} and deleted_at is null
      union all select 1 from ca_score_entries where student_id = ${studentId} and deleted_at is null`).as('marks'),
    has(sql`select 1 from attendance where student_id = ${studentId} and deleted_at is null`).as('attendance'),
  ]).executeTakeFirstOrThrow()
  return [bills && 'bills', payments && 'payments', marks && 'marks', attendance && 'attendance'].filter((x) => x !== false)
}

export const studentRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get('/students', {
    config: { access: 'students' },
    schema: {
      querystring: z.object({
        classId: z.uuid().optional(),
        parentId: z.uuid().optional(),
        /** left: everyone who isn't at the school any more, however they left. */
        status: z.enum([...STATUSES, 'left', 'all']).default('active'),
        q: z.string().trim().max(100).optional(),
      }),
    },
  }, async (request) =>
    request.withSchool(async (tx) => {
      const { classId, parentId, status, q } = request.query
      let query = selectStudents(tx)
      if (classId) query = query.where('s.classId', '=', classId)
      if (parentId) query = query.where('s.parentId', '=', parentId)
      if (status === 'left') query = query.where('s.status', '<>', 'active')
      else if (status !== 'all') query = query.where('s.status', '=', status)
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

  // Students are added and edited through routes/sync.ts.

  // Only for a pupil added by mistake: anyone with records is marked as left instead.
  app.delete('/students/:id', { config: { access: 'students:write' }, schema: { params: idParams } }, async (request, reply) => {
    await request.withSchool(async (tx) => {
      const { id } = request.params
      const pupil = await tx.selectFrom('students').select(['name', 'status']).where('id', '=', id).where('deletedAt', 'is', null).forUpdate().executeTakeFirst()
      if (!pupil) throw notFound('Student')
      const records = await recordsOf(tx, id)
      if (records.length > 0) {
        const instead = pupil.status === 'active' ? ' If they left the school, mark them as left on their page.' : ''
        throw conflict(`${pupil.name} has ${new Intl.ListFormat('en-GB').format(records)} on the records, so can’t be deleted.${instead}`, { records })
      }
      await softDelete(tx, 'students', id, 'Student')
      await request.audit(tx, { action: 'student.delete', entity: 'students', entityId: request.params.id })
    })
    return reply.status(204).send()
  })
}
