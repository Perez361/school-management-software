import type { DB, Tx } from '@sms/db'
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
export const isoDate = z.iso.date()

/** A photo: an embedded image (data:image/…;base64) or an https address. */
export const imageUrl = z.string().max(1_000_000, 'The photo is too large (max ~750 KB)')
  .refine((v) => /^data:image\/(png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(v) || /^https:\/\/\S+$/.test(v), 'Must be an image')

/** An email that may be left blank (empty text means none). */
export const optionalEmail = z.preprocess(
  (v) => (typeof v === 'string' && v.trim() === '' ? null : v),
  z.email().nullish(),
)
