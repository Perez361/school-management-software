import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { sql } from 'kysely'
import { z } from 'zod'
import { notFound } from '../lib/errors.js'
import { idParams, resolveTermId } from '../lib/queries.js'

export const reportRoutes: FastifyPluginAsyncZod = async (app) => {
  // Everything needed to print one student's terminal report.
  app.get('/students/:id/report-card', {
    config: { access: 'reports' },
    schema: { params: idParams, querystring: z.object({ termId: z.uuid().optional() }) },
  }, async (request) =>
    request.withSchool(async (tx) => {
      const studentId = request.params.id
      const termId = await resolveTermId(tx, request.query.termId)

      const student = await tx.selectFrom('students as s')
        .innerJoin('classes as c', 'c.id', 's.classId')
        .select(['s.id', 's.studentNo', 's.name', 's.gender', 's.dateOfBirth', 's.photoUrl', 's.status',
          's.classId', 'c.name as className'])
        .where('s.id', '=', studentId).where('s.deletedAt', 'is', null).executeTakeFirst()
      if (!student) throw notFound('Student')

      const school = await tx.selectFrom('schools')
        .select(['name', 'motto', 'address', 'phone', 'email', 'logoUrl', 'reportNextTermName', 'reportNextTermFeeMinor'])
        .executeTakeFirstOrThrow()
      const term = await tx.selectFrom('terms as t').innerJoin('academicYears as y', 'y.id', 't.academicYearId')
        .select(['t.id', 't.name', 't.sequence', 't.startsOn', 't.endsOn', 'y.name as academicYear'])
        .where('t.id', '=', termId).executeTakeFirstOrThrow()

      const results = await tx.selectFrom('results as r').innerJoin('subjects as sub', 'sub.id', 'r.subjectId')
        .select(['r.subjectId', 'sub.name as subject', 'sub.code as subjectCode', 'r.ca', 'r.exam', 'r.total',
          'r.grade', 'r.remark', 'r.classId'])
        .where('r.studentId', '=', studentId).where('r.termId', '=', termId).where('r.deletedAt', 'is', null)
        .orderBy('sub.name').execute()

      // Rank within the class the results were recorded in (correct even after promotion).
      const classId = results[0]?.classId ?? student.classId
      const className = classId === student.classId ? student.className
        : (await tx.selectFrom('classes').select('name').where('id', '=', classId).executeTakeFirstOrThrow()).name
      const ranking = await tx.selectFrom('results as r')
        .select(['r.studentId'])
        .select(sql<number>`round(avg(r.total), 2)::float8`.as('average'))
        .select(sql<number>`rank() over (order by avg(r.total) desc)::int`.as('position'))
        .where('r.classId', '=', classId).where('r.termId', '=', termId).where('r.deletedAt', 'is', null)
        .groupBy('r.studentId').execute()
      const mine = ranking.find((r) => r.studentId === studentId)

      const billing = await tx.selectFrom('invoiceBalances')
        .select([
          sql<number>`coalesce(sum(total_minor), 0)::int8`.as('totalMinor'),
          sql<number>`coalesce(sum(paid_minor), 0)::int8`.as('paidMinor'),
          sql<number>`coalesce(sum(balance_minor), 0)::int8`.as('balanceMinor'),
        ])
        .where('studentId', '=', studentId).where('termId', '=', termId).executeTakeFirstOrThrow()

      const attendance = await tx.selectFrom('attendance')
        .select([
          sql<number>`count(*)::int`.as('totalDays'),
          sql<number>`count(*) filter (where status = 'present')::int`.as('present'),
          sql<number>`count(*) filter (where status = 'absent')::int`.as('absent'),
          sql<number>`count(*) filter (where status = 'late')::int`.as('late'),
          sql<number>`count(*) filter (where status = 'excused')::int`.as('excused'),
        ])
        .where('studentId', '=', studentId).where('termId', '=', termId).where('deletedAt', 'is', null)
        .executeTakeFirstOrThrow()

      return {
        school,
        term,
        student: { ...student, classId, className },
        results: results.map(({ classId: _c, ...r }) => r),
        average: mine?.average ?? null,
        position: mine?.position ?? null,
        classSize: ranking.length,
        billing,
        attendance,
      }
    }))
}
