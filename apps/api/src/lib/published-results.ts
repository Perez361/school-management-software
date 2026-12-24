// What parents are given: each pupil's marks as they were when the school
// published the term, kept beside the PDF made from them. Marks corrected
// afterwards reach parents when the school publishes again, in the app and on
// the PDF together (docs/adr/0002).
import type { Tx } from '@sms/db'
import { sql } from 'kysely'
import type { ReportCard } from './report-data.js'

export interface PublishedCard {
  className: string
  average: number | null
  position: number | null
  classSize: number
  results: { subjectId: string; subject: string; ca: number; exam: number; total: number; grade: string | null; remark: string | null }[]
}

export const publishedCard = (card: ReportCard): PublishedCard => ({
  className: card.student.className, average: card.average, position: card.position, classSize: card.classSize,
  results: card.results.map(({ subjectId, subject, ca, exam, total, grade, remark }) => ({ subjectId, subject, ca, exam, total, grade, remark })),
})

/** The same marks and position. (Another pupil leaving the class is not a correction.) */
function sameMarks(a: PublishedCard, b: PublishedCard): boolean {
  const marks = (c: PublishedCard) => JSON.stringify([c.average, c.position,
    c.results.map((r) => [r.subjectId, r.ca, r.exam, r.total, r.grade]).sort(([x], [y]) => (String(x) < String(y) ? -1 : 1))])
  return marks(a) === marks(b)
}

export async function keepCard(
  tx: Tx, { schoolId, studentId, termId }: { schoolId: string; studentId: string; termId: string }, card: PublishedCard, file: { key: string; size: number },
): Promise<void> {
  const before = await tx.selectFrom('studentReportCards').select(['card', 'unannounced', 'deletedAt'])
    .where('studentId', '=', studentId).where('termId', '=', termId).forUpdate().executeTakeFirst()
  const isNew = !before || before.deletedAt !== null
  const values = {
    fileKey: file.key, fileSize: file.size, generatedAt: new Date(), card: JSON.stringify(card),
    // Kept until the parents are told, so a job that stops half way still tells everyone.
    unannounced: isNew ? 'new' : before.unannounced ?? (sameMarks(before.card as unknown as PublishedCard, card) ? null : 'corrected'),
  }
  await tx.insertInto('studentReportCards').values({ schoolId, studentId, termId, ...values })
    .onConflict((oc) => oc.columns(['studentId', 'termId']).doUpdateSet({ ...values, deletedAt: null })).execute()
}

/** Takes back the cards of pupils who no longer have results in the term. */
export async function dropOtherCards(tx: Tx, termId: string, keep: string[]): Promise<void> {
  let query = tx.updateTable('studentReportCards').set({ deletedAt: new Date() }).where('termId', '=', termId).where('deletedAt', 'is', null)
  if (keep.length > 0) query = query.where('studentId', 'not in', keep)
  await query.execute()
}

/** The pupils whose parents are still to be told about their card. Asking marks them as told. */
export async function takeUnannounced(tx: Tx, termId: string): Promise<{ new: string[]; corrected: string[] }> {
  const rows = await tx.selectFrom('studentReportCards').select(['id', 'studentId', 'unannounced'])
    .where('termId', '=', termId).where('deletedAt', 'is', null).where('unannounced', 'is not', null).forUpdate().execute()
  if (rows.length > 0) await tx.updateTable('studentReportCards').set({ unannounced: null }).where('id', 'in', rows.map((r) => r.id)).execute()
  const of = (kind: string) => rows.filter((r) => r.unannounced === kind).map((r) => r.studentId)
  return { new: of('new'), corrected: of('corrected') }
}

/** A pupil's published results, newest term first. */
export async function publishedResults(tx: Tx, studentId: string) {
  const rows = await tx.selectFrom('studentReportCards as c')
    .innerJoin('terms as t', 't.id', 'c.termId').innerJoin('academicYears as y', 'y.id', 't.academicYearId')
    .select(['t.id as termId', 't.name as termName', 'y.name as academicYear', 't.resultsPublishedAt as publishedAt', 'c.card'])
    .where('c.studentId', '=', studentId).where('c.deletedAt', 'is', null)
    .where('t.resultsPublishedAt', 'is not', null).where('t.deletedAt', 'is', null)
    .orderBy('y.name', 'desc').orderBy('t.sequence', 'desc').execute()
  return rows.map(({ card, ...term }) => ({ ...term, ...(card as unknown as PublishedCard) })).filter((r) => r.results.length > 0)
}

/** How many marks differ from what parents were given: changed, added or deleted since. */
export async function marksChangedSince(tx: Tx, termId: string): Promise<number> {
  const { rows } = await sql<{ n: number }>`
    with live as (
      select r.student_id, r.subject_id, row(r.ca, r.exam, round(r.total, 1), r.grade) as mark
      from results r join students s on s.id = r.student_id
      where r.term_id = ${termId} and r.deleted_at is null and s.deleted_at is null
    ), published as (
      select c.student_id, (m->>'subjectId')::uuid as subject_id,
        row((m->>'ca')::numeric, (m->>'exam')::numeric, (m->>'total')::numeric, m->>'grade') as mark
      from student_report_cards c join students s on s.id = c.student_id, jsonb_array_elements(c.card->'results') m
      where c.term_id = ${termId} and c.deleted_at is null and s.deleted_at is null
    )
    select count(*)::int as n from live full join published using (student_id, subject_id)
    where live.mark is distinct from published.mark`.execute(tx)
  return rows[0].n
}
