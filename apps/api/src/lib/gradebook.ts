// The gradebook on the server: keeps every saved result in step with the CA
// scores behind it. The rules themselves (CA, totals, grades, averages,
// positions) are in @sms/shared/gradebook, used by the desktop and PDFs too.
import type { Tx } from '@sms/db'
import { caFromScores, rankClass, resultOf, type Standing } from '@sms/shared/gradebook'
import { sql } from 'kysely'

/** One subject's marks in one term. */
export interface MarkSheet {
  subjectId: string
  termId: string
}

/**
 * Until the transaction ends nobody else can change marks on this sheet, so a
 * CA score and an exam mark saved at the same moment can't miss each other.
 * Take it before reading or writing either.
 */
export async function lockSheet(tx: Tx, { subjectId, termId }: MarkSheet): Promise<void> {
  await sql`select pg_advisory_xact_lock(hashtextextended(${`marks:${subjectId}:${termId}`}, 0))`.execute(tx)
}

/** Each pupil's CA out of 50, from their scores. Pupils with none are not in it. */
async function caOf(tx: Tx, { subjectId, termId }: MarkSheet, studentIds: string[]): Promise<Map<string, number>> {
  const rows = await tx.selectFrom('caScoreEntries')
    .select(['studentId', sql<number>`sum(score)::float8`.as('score'), sql<number>`sum(max_score)::float8`.as('maxScore')])
    .where('subjectId', '=', subjectId).where('termId', '=', termId).where('deletedAt', 'is', null)
    .where('studentId', 'in', studentIds).groupBy('studentId').execute()
  return new Map(rows.map((r) => [r.studentId, caFromScores([r])!]))
}

const savedOn = (tx: Tx, { subjectId, termId }: MarkSheet, studentIds: string[]) =>
  tx.selectFrom('results').select(['studentId', 'classId', 'ca', 'exam'])
    .where('subjectId', '=', subjectId).where('termId', '=', termId).where('deletedAt', 'is', null)
    .where('studentId', 'in', studentIds).execute()

/** The results saved on a (locked) sheet for these pupils, and the CA each should have. */
export async function sheetFor(tx: Tx, sheet: MarkSheet, studentIds: string[]) {
  const saved = new Map((await savedOn(tx, sheet, studentIds)).map((r) => [r.studentId, r]))
  const ca = await caOf(tx, sheet, studentIds)
  return {
    saved,
    /** From the scores; a result with no scores behind it keeps the CA it was saved with. */
    ca: (studentId: string) => ca.get(studentId) ?? saved.get(studentId)?.ca ?? 0,
  }
}

/** Writes results, working out each total, grade and remark. One per pupil. */
export async function writeResults(
  tx: Tx, schoolId: string, { subjectId, termId }: MarkSheet, marks: { studentId: string; classId: string; ca: number; exam: number }[],
) {
  if (marks.length === 0) return
  await tx.insertInto('results')
    .values(marks.map(({ studentId, classId, ca, exam }) => ({ schoolId, studentId, subjectId, termId, classId, ...resultOf(ca, exam) })))
    .onConflict((oc) => oc.columns(['studentId', 'subjectId', 'termId']).where('deletedAt', 'is', null).doUpdateSet((eb) => ({
      classId: eb.ref('excluded.classId'), ca: eb.ref('excluded.ca'), exam: eb.ref('excluded.exam'),
      total: eb.ref('excluded.total'), grade: eb.ref('excluded.grade'), remark: eb.ref('excluded.remark'),
    })))
    .execute()
}

/**
 * After CA scores on a (locked) sheet were added, corrected or deleted: puts
 * the new CA in the results already saved for these pupils. With no scores
 * left the CA is 0. Answers with the results that changed, for the audit log.
 */
export async function caChanged(tx: Tx, schoolId: string, sheet: MarkSheet, studentIds: string[]) {
  const ca = await caOf(tx, sheet, studentIds)
  const changed = (await savedOn(tx, sheet, studentIds))
    .map((r) => ({ ...r, before: r.ca, ca: ca.get(r.studentId) ?? 0 }))
    .filter((r) => r.ca !== r.before)
  await writeResults(tx, schoolId, sheet, changed)
  return changed.map(({ studentId, before, ca: after }) => ({ studentId, ca: { before, after } }))
}

/**
 * Each class's pupils in order for a term, from the marks recorded in that
 * class (so it stays right after promotion). Pupils who have left since still
 * count; pupils deleted from the records don't.
 */
export async function standings(tx: Tx, termId: string, classIds: string[]): Promise<Map<string, Map<string, Standing>>> {
  if (classIds.length === 0) return new Map()
  const marks = await tx.selectFrom('results as r').innerJoin('students as s', 's.id', 'r.studentId')
    .select(['r.classId', 'r.studentId', 'r.total'])
    .where('r.termId', '=', termId).where('r.classId', 'in', classIds)
    .where('r.deletedAt', 'is', null).where('s.deletedAt', 'is', null).execute()
  return new Map(classIds.map((classId) =>
    [classId, new Map(rankClass(marks.filter((m) => m.classId === classId)).map((s) => [s.studentId, s]))]))
}
