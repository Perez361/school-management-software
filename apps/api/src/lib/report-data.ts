// The data behind report cards and fee statements, loaded for many students
// at once (a few queries for a whole school, not a few per student). Used by
// GET /students/:id/report-card and by the background report jobs.
import type { Tx } from '@sms/db'
import type { FeeStatementData } from '@sms/reports/fee-statements'
import type { ReportCardData } from '@sms/reports/report-cards'
import { averageOf } from '@sms/shared/gradebook'
import { sql } from 'kysely'
import { creditOnBills, feesForTerm } from './fee-accounts.js'
import { standings } from './gradebook.js'

export interface StudentScope {
  /** These students (any status). */
  studentIds?: string[]
  /** Otherwise the active students of one class, or of the whole school. */
  classId?: string | null
}

export interface ReportCard extends ReportCardData {
  student: ReportCardData['student'] & { gender: string; dateOfBirth: string; photoUrl: string | null; status: string; classId: string }
  term: ReportCardData['term'] & { id: string; startsOn: string | null; endsOn: string | null; sequence: number }
  school: ReportCardData['school'] & { motto: string | null; address: string | null; phone: string | null; email: string | null; logoUrl: string | null }
  results: (ReportCardData['results'][number] & { subjectId: string; subjectCode: string })[]
}

/** Report cards for a term, ordered by class then name. Runs inside the school's transaction. */
export async function loadReportCards(tx: Tx, termId: string, scope: StudentScope): Promise<ReportCard[]> {
  let studentsQuery = tx.selectFrom('students as s')
    .innerJoin('classes as c', 'c.id', 's.classId')
    .select(['s.id', 's.studentNo', 's.name', 's.gender', 's.dateOfBirth', 's.photoUrl', 's.status', 's.classId', 'c.name as className'])
    .where('s.deletedAt', 'is', null)
  if (scope.studentIds) studentsQuery = studentsQuery.where('s.id', 'in', scope.studentIds.length ? scope.studentIds : ['00000000-0000-0000-0000-000000000000'])
  else {
    studentsQuery = studentsQuery.where('s.status', '=', 'active')
    if (scope.classId) studentsQuery = studentsQuery.where('s.classId', '=', scope.classId)
  }
  const students = await studentsQuery.orderBy('c.name').orderBy('s.name').execute()
  if (students.length === 0) return []
  const ids = students.map((s) => s.id)

  const school = await tx.selectFrom('schools')
    .select(['name', 'motto', 'address', 'phone', 'email', 'logoUrl', 'reportNextTermName', 'reportNextTermFeeMinor'])
    .executeTakeFirstOrThrow()
  const term = await tx.selectFrom('terms as t').innerJoin('academicYears as y', 'y.id', 't.academicYearId')
    .select(['t.id', 't.name', 't.sequence', 't.startsOn', 't.endsOn', 'y.name as academicYear'])
    .where('t.id', '=', termId).executeTakeFirstOrThrow()

  const results = await tx.selectFrom('results as r').innerJoin('subjects as sub', 'sub.id', 'r.subjectId')
    .select(['r.studentId', 'r.subjectId', 'sub.name as subject', 'sub.code as subjectCode', 'r.ca', 'r.exam', 'r.total', 'r.grade', 'r.remark', 'r.classId'])
    .where('r.studentId', 'in', ids).where('r.termId', '=', termId).where('r.deletedAt', 'is', null)
    .orderBy('sub.name').execute()

  const inOrder = await standings(tx, termId, [...new Set(results.map((r) => r.classId))])

  const fees = await feesForTerm(tx, ids, termId)

  const attendance = await tx.selectFrom('attendance')
    .select(['studentId',
      sql<number>`count(*)::int`.as('totalDays'),
      sql<number>`count(*) filter (where status = 'present')::int`.as('present'),
      sql<number>`count(*) filter (where status = 'absent')::int`.as('absent'),
      sql<number>`count(*) filter (where status = 'late')::int`.as('late'),
      sql<number>`count(*) filter (where status = 'excused')::int`.as('excused'),
    ])
    .where('studentId', 'in', ids).where('termId', '=', termId).where('deletedAt', 'is', null)
    .groupBy('studentId').execute()

  const classNames = new Map(students.map((s) => [s.classId, s.className]))
  const missingClasses = [...new Set(results.map((r) => r.classId))].filter((id) => !classNames.has(id))
  if (missingClasses.length) {
    for (const c of await tx.selectFrom('classes').select(['id', 'name']).where('id', 'in', missingClasses).execute()) classNames.set(c.id, c.name)
  }

  const resultsBy = groupBy(results, (r) => r.studentId)
  const attBy = new Map(attendance.map((a) => [a.studentId, a]))

  return students.map((student) => {
    const mine = resultsBy.get(student.id) ?? []
    const classId = mostCommon(mine.map((r) => r.classId)) ?? student.classId
    const ranked = inOrder.get(classId)
    const f = fees.get(student.id)
    const a = attBy.get(student.id)
    return {
      school: { ...school, reportNextTermFeeMinor: Number(school.reportNextTermFeeMinor ?? 0) },
      term,
      student: { ...student, classId, className: classNames.get(classId) ?? student.className },
      results: mine.map(({ studentId: _s, classId: _c, ...r }) => ({ ...r, ca: Number(r.ca), exam: Number(r.exam), total: Number(r.total) })),
      average: averageOf(mine.map((r) => Number(r.total))),
      position: ranked?.get(student.id)?.position ?? null,
      classSize: ranked?.size ?? 0,
      billing: {
        totalMinor: f?.totalMinor ?? 0, paidMinor: f?.collectedMinor ?? 0, owedMinor: f?.outstandingMinor ?? 0,
        overpaidMinor: f?.overpaidMinor ?? 0, earlierOwedMinor: f?.earlierOwedMinor ?? 0,
      },
      attendance: { totalDays: a?.totalDays ?? 0, present: a?.present ?? 0, absent: a?.absent ?? 0, late: a?.late ?? 0, excused: a?.excused ?? 0 },
    }
  })
}

/** Every (not voided) invoice of a term, optionally one class, with its lines. */
export async function loadFeeStatements(tx: Tx, termId: string, classId?: string | null): Promise<FeeStatementData[]> {
  let query = tx.selectFrom('studentInvoices as i')
    .innerJoin('students as s', 's.id', 'i.studentId')
    .innerJoin('classes as c', 'c.id', 's.classId')
    .innerJoin('terms as t', 't.id', 'i.termId')
    .innerJoin('academicYears as y', 'y.id', 't.academicYearId')
    .leftJoin('invoiceBalances as b', 'b.invoiceId', 'i.id')
    .select(['i.id', 'i.invoiceNo', 's.name as studentName', 's.studentNo', 'c.name as className', 't.name as termName', 'y.name as academicYear',
      sql<number>`coalesce(b.total_minor, 0)::int8`.as('totalMinor'),
      sql<number>`coalesce(b.paid_minor, 0)::int8`.as('paidMinor'),
    ])
    .where('i.termId', '=', termId).where('i.status', '<>', 'void').where('i.deletedAt', 'is', null)
  if (classId) query = query.where('s.classId', '=', classId)
  const invoices = await query.orderBy('c.name').orderBy('s.name').execute()
  if (invoices.length === 0) return []
  const lines = await tx.selectFrom('invoiceLines').select(['invoiceId', 'description', 'amountMinor'])
    .where('invoiceId', 'in', invoices.map((i) => i.id)).where('deletedAt', 'is', null).orderBy('createdAt').execute()
  const linesBy = groupBy(lines, (l) => l.invoiceId)
  const creditBy = groupBy(await creditOnBills(tx, invoices.map((i) => i.id)), (c) => c.invoiceId)
  return invoices.map(({ id, ...inv }) => ({
    ...inv,
    totalMinor: Number(inv.totalMinor), paidMinor: Number(inv.paidMinor),
    creditUsedMinor: (creditBy.get(id) ?? []).reduce((n, c) => n + c.amountMinor, 0),
    lines: (linesBy.get(id) ?? []).map((l) => ({ description: l.description, amountMinor: Number(l.amountMinor) })),
  }))
}

/** The class most of a pupil's marks were recorded in, if they moved during the term. */
function mostCommon(ids: string[]): string | undefined {
  const count = (id: string) => ids.filter((x) => x === id).length
  return ids.reduce<string | undefined>((best, id) => (best === undefined || count(id) > count(best) ? id : best), undefined)
}

function groupBy<T, K>(rows: T[], key: (row: T) => K): Map<K, T[]> {
  const map = new Map<K, T[]>()
  for (const row of rows) {
    const k = key(row)
    const list = map.get(k)
    if (list) list.push(row)
    else map.set(k, [row])
  }
  return map
}
