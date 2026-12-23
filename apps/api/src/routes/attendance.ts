import type { Tx } from '@sms/db'
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { sql } from 'kysely'
import { z } from 'zod'
import { badRequest } from '../lib/errors.js'
import { writeAudit, type Actor } from '../lib/actor.js'
import { isoDate, mustExist, resolveTermId, whyLeftOut } from '../lib/queries.js'

const STATUS = z.enum(['present', 'absent', 'late', 'excused'])

export const attendanceInput = z.object({
  classId: z.uuid(),
  date: isoDate,
  termId: z.uuid().optional(),
  records: z.array(z.object({ studentId: z.uuid(), status: STATUS })).min(1).max(500),
})

/**
 * Takes (or corrects) the register for a class on one day. For each student
 * the mark taken later (`takenAt`) is kept, whichever arrives first; those who
 * already had a later one are listed in `keptLater`.
 *
 * A register that waited on a computer (`saveWhatFits`) may name pupils who
 * have since moved class or were never admitted: everyone still in the class
 * is saved and the rest are listed in `leftOut`. Nothing is saved if nobody fits.
 */
export async function saveAttendance(
  tx: Tx, actor: Actor, input: z.infer<typeof attendanceInput>,
  { saveWhatFits = false, takenAt = new Date() }: { saveWhatFits?: boolean; takenAt?: Date } = {},
) {
  const { classId, date } = input
  await mustExist(tx, 'classes', classId, 'Class')
  const termId = await resolveTermId(tx, input.termId)
  const ids = [...new Set(input.records.map((r) => r.studentId))]
  const inClass = new Set((await tx.selectFrom('students').select('id')
    .where('id', 'in', ids).where('classId', '=', classId).where('deletedAt', 'is', null).execute()).map((s) => s.id))
  const missing = ids.filter((id) => !inClass.has(id))
  const leftOut = await whyLeftOut(tx, missing)
  if (missing.length > 0 && !saveWhatFits) throw badRequest('Some students are not in this class', { leftOut })
  if (missing.length > 0 && inClass.size === 0) throw badRequest('None of these students are in this class any more', { leftOut })

  // One mark per student (the last, if named twice), always in the same order
  // so two registers saved at once can't lock each other out.
  const marks = [...new Map(input.records.filter((r) => inClass.has(r.studentId)).map((r) => [r.studentId, r.status]))]
    .sort(([a], [b]) => a.localeCompare(b))
  const saved = new Set((await tx.insertInto('attendance')
    .values(marks.map(([studentId, status]) => ({ schoolId: actor.schoolId, studentId, classId, termId, date, status, takenAt })))
    .onConflict((oc) => oc.columns(['studentId', 'date']).where('deletedAt', 'is', null)
      .doUpdateSet((eb) => ({
        status: eb.ref('excluded.status'), classId: eb.ref('excluded.classId'),
        termId: eb.ref('excluded.termId'), takenAt: eb.ref('excluded.takenAt'),
      }))
      .whereRef('attendance.takenAt', '<=', 'excluded.takenAt'))
    .returning('studentId').execute()).map((r) => r.studentId))
  await writeAudit(tx, actor, { action: 'attendance.save', entity: 'attendance', data: { classId, date, count: saved.size } })
  return { saved: saved.size, keptLater: marks.map(([id]) => id).filter((id) => !saved.has(id)), leftOut }
}

const countByStatus = {
  totalDays: sql<number>`count(*)::int`,
  present: sql<number>`count(*) filter (where a.status = 'present')::int`,
  absent: sql<number>`count(*) filter (where a.status = 'absent')::int`,
  late: sql<number>`count(*) filter (where a.status = 'late')::int`,
  excused: sql<number>`count(*) filter (where a.status = 'excused')::int`,
}

export const attendanceRoutes: FastifyPluginAsyncZod = async (app) => {
  // The class register for one day: every active student, with their status if taken.
  app.get('/attendance', {
    config: { access: 'attendance' },
    schema: { querystring: z.object({ classId: z.uuid(), date: isoDate }) },
  }, async (request) =>
    request.withSchool(async (tx) => {
      const { classId, date } = request.query
      await mustExist(tx, 'classes', classId, 'Class')
      return tx.selectFrom('students as s')
        .leftJoin('attendance as a', (j) => j.onRef('a.studentId', '=', 's.id')
          .on('a.date', '=', date).on('a.deletedAt', 'is', null))
        .select(['s.id as studentId', 's.name as studentName', 's.studentNo', 'a.id', 'a.status'])
        .where('s.classId', '=', classId).where('s.deletedAt', 'is', null).where('s.status', '=', 'active')
        .orderBy('s.name').execute()
    }))

  // Take (or correct) the register for a class on one day.
  app.put('/attendance', {
    config: { access: 'attendance' },
    schema: { body: attendanceInput },
  }, async (request) =>
    request.withSchool((tx) => saveAttendance(tx, request.staff(), request.body)))

  app.get('/attendance/summary', {
    config: { access: 'attendance' },
    schema: { querystring: z.object({ studentId: z.uuid(), termId: z.uuid().optional() }) },
  }, async (request) =>
    request.withSchool(async (tx) => {
      const termId = await resolveTermId(tx, request.query.termId)
      return tx.selectFrom('attendance as a')
        .select((eb) => Object.entries(countByStatus).map(([k, v]) => v.as(k)))
        .where('a.studentId', '=', request.query.studentId).where('a.termId', '=', termId)
        .where('a.deletedAt', 'is', null)
        .executeTakeFirstOrThrow()
    }))

  app.get('/attendance/class-summary', {
    config: { access: 'attendance' },
    schema: { querystring: z.object({ classId: z.uuid(), termId: z.uuid().optional() }) },
  }, async (request) =>
    request.withSchool(async (tx) => {
      const termId = await resolveTermId(tx, request.query.termId)
      return tx.selectFrom('students as s')
        .leftJoin('attendance as a', (j) => j.onRef('a.studentId', '=', 's.id')
          .on('a.termId', '=', termId).on('a.deletedAt', 'is', null))
        .select(['s.id as studentId', 's.name as studentName', 's.studentNo'])
        .select([
          sql<number>`count(a.id)::int`.as('totalDays'),
          sql<number>`count(a.id) filter (where a.status = 'present')::int`.as('present'),
          sql<number>`count(a.id) filter (where a.status = 'absent')::int`.as('absent'),
          sql<number>`count(a.id) filter (where a.status = 'late')::int`.as('late'),
          sql<number>`count(a.id) filter (where a.status = 'excused')::int`.as('excused'),
        ])
        .where('s.classId', '=', request.query.classId).where('s.deletedAt', 'is', null).where('s.status', '=', 'active')
        .groupBy(['s.id', 's.name', 's.studentNo'])
        .orderBy('s.name').execute()
    }))
}
