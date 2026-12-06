import type { Tx } from '@sms/db'
import { GES_SUBJECTS } from '@sms/shared/subjects'
import { sql } from 'kysely'

/**
 * Ghana's school year runs September to July in three terms:
 *   Term 1 Sep–Dec, Term 2 Jan–Apr, Term 3 May–Aug.
 * Returns the academic year name and current term for a date.
 */
export function academicPeriodFor(date: Date): { yearName: string; termSequence: 1 | 2 | 3 } {
  const month = date.getUTCMonth() + 1  // 1–12
  const year = date.getUTCFullYear()
  const startYear = month >= 9 ? year : year - 1
  const termSequence = month >= 9 ? 1 : month <= 4 ? 2 : 3
  return { yearName: `${startYear}/${startYear + 1}`, termSequence }
}

/** Creates the academic year (3 terms, one current) and default GES subjects for a new school. */
export async function setUpNewSchool(tx: Tx, schoolId: string, now = new Date()): Promise<void> {
  const { yearName, termSequence } = academicPeriodFor(now)
  const year = await tx.insertInto('academicYears')
    .values({ schoolId, name: yearName })
    .returning('id').executeTakeFirstOrThrow()
  await tx.insertInto('terms')
    .values([1, 2, 3].map((sequence) => ({
      schoolId,
      academicYearId: year.id,
      name: `Term ${sequence}`,
      sequence,
      isCurrent: sequence === termSequence,
    })))
    .execute()
  await tx.insertInto('subjects')
    .values(GES_SUBJECTS.map((s) => ({ schoolId, name: s.name, code: s.code })))
    .execute()
}

/** Next value of a per-school counter (1, 2, 3 …), safe under concurrent requests. */
export async function nextNumber(tx: Tx, schoolId: string, counter: string): Promise<number> {
  const { rows } = await sql<{ value: string | number }>`
    select app.next_number(${schoolId}, ${counter}) as value`.execute(tx)
  return Number(rows[0].value)
}

export const pad = (n: number, width: number) => String(n).padStart(width, '0')
