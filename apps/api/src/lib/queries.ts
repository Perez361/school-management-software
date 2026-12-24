import type { DB, Tx } from '@sms/db'
import type { LeftOut } from '@sms/shared/answers'
import { LIMITS } from '@sms/shared/people'
import { z } from 'zod'
import { badRequest, notFound } from './errors.js'

/** The given term (checked to exist in this school), or the school's current term. */
export async function resolveTermId(tx: Tx, termId?: string | null): Promise<string> {
  if (termId) {
    const term = await tx.selectFrom('terms').select('id')
      .where('id', '=', termId).where('deletedAt', 'is', null).executeTakeFirst()
    if (!term) throw notFound('Term')
    return term.id
  }
  const current = await tx.selectFrom('terms').select('id')
    .where('isCurrent', '=', true).where('deletedAt', 'is', null).executeTakeFirst()
  if (!current) throw badRequest('No current term is set. Choose one in Settings, under Academic Calendar.')
  return current.id
}

type SoftDeletable = {
  [K in keyof DB]: DB[K] extends { deletedAt: unknown; id: unknown } ? K : never
}[keyof DB]

/** Marks a row deleted (so the deletion syncs to other devices). 404 if missing. */
export async function softDelete(tx: Tx, table: SoftDeletable, id: string, what: string): Promise<void> {
  const row = await tx.updateTable(table as 'students')
    .set({ deletedAt: new Date() })
    .where('id', '=', id).where('deletedAt', 'is', null)
    .returning('id').executeTakeFirst()
  if (!row) throw notFound(what)
}

/** Throws 404 unless a live row with this id exists in the caller's school. */
export async function mustExist(tx: Tx, table: SoftDeletable, id: string, what: string): Promise<void> {
  const row = await tx.selectFrom(table as 'students').select('id')
    .where('id', '=', id).where('deletedAt', 'is', null).executeTakeFirst()
  if (!row) throw notFound(what)
}

// ── Common request schemas ─────────────────────────────────────────────────

export const idParams = z.object({ id: z.uuid() })
export const optionalText = (max = 500) =>
  z.string().trim().max(max).transform((v) => (v === '' ? null : v)).nullish()
/** A person's name. The desktop's forms check the same limits before saving. */
export const personName = z.string().trim().min(LIMITS.name.min).max(LIMITS.name.max)
export const isoDate = z.iso.date()

/** A photo: an embedded image (data:image/…;base64) or an https address. */
export const imageUrl = z.string().max(1_000_000, 'The photo is too large (max ~750 KB)')
  .refine((v) => /^data:image\/(png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(v) || /^https:\/\/\S+$/.test(v), 'Must be an image')

/** An email that may be left blank (empty text means none). */
export const optionalEmail = z.preprocess(
  (v) => (typeof v === 'string' && v.trim() === '' ? null : v),
  z.email().max(LIMITS.email.max).nullish(),
)

/** Why each of these pupils was left out of a change: moved to another class, left the school, or not on the records. */
export async function whyLeftOut(tx: Tx, studentIds: string[]): Promise<LeftOut[]> {
  if (studentIds.length === 0) return []
  const rows = await tx.selectFrom('students as s').leftJoin('classes as c', 'c.id', 's.classId')
    .select(['s.id', 's.name', 's.status', 'c.name as className'])
    .where('s.id', 'in', studentIds).where('s.deletedAt', 'is', null).execute()
  const found = new Map(rows.map((r) => [r.id, r]))
  return studentIds.map((studentId) => {
    const row = found.get(studentId)
    return row
      ? { studentId, name: row.name, reason: row.status === 'active' ? 'moved' as const : 'left' as const, className: row.className }
      : { studentId, name: null, reason: 'not_found' as const, className: null }
  })
}
