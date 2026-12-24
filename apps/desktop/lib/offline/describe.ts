/** Waiting changes and what the server said about them, in words. */
import type { RecordedPayment } from '../api'
import { ApiError } from '../http'
import type { LeftOut, Review } from './outbox'

const NOT_ON_RECORDS = 'not on the school’s records'

/** Who a change left out, by name where anyone knows it, and why. */
export function leftOutText(leftOut: LeftOut[], names: ReadonlyMap<string, string> = new Map()): string {
  return leftOut.map((p) => {
    const name = p.name ?? names.get(p.studentId)
    if (p.reason === 'left') return `${name ?? 'a pupil'} (left the school)`
    if (p.reason === 'moved') return `${name ?? 'a pupil'} (now in ${p.className ?? 'another class'})`
    return name ? `${name} (${NOT_ON_RECORDS})` : `a pupil ${NOT_ON_RECORDS}`
  }).join(', ')
}

/** The payment that a refused one may repeat, if one was named (see lib/duplicates.ts). */
export function possibleDuplicateIn(error: { details?: unknown } | null | undefined): RecordedPayment | null {
  return (error?.details as { possibleDuplicate?: RecordedPayment } | undefined)?.possibleDuplicate ?? null
}

/** Why a change needs review, in a few words after its label. */
export function whyReview(r: Pick<Review, 'status'>): string {
  switch (r.status) {
    case 'conflict': return 'someone else changed the same thing'
    case 'partial': return 'not saved for every pupil'
    case 'rejected': return 'the server did not accept it'
    case 'failed': return 'the server could not save it'
  }
}

/**
 * A register or mark sheet refused because of pupils who can't be on it any
 * more: who they are, so the screen can take them off and the rest can be
 * saved, and what to tell the person. No pupils for any other error.
 */
export function refusedPupils(e: unknown): { ids: ReadonlySet<string>; message: string } {
  const message = e instanceof Error ? e.message : String(e)
  const leftOut = (e instanceof ApiError ? (e.details as { leftOut?: LeftOut[] } | undefined)?.leftOut : undefined) ?? []
  return {
    ids: new Set(leftOut.map((p) => p.studentId)),
    message: leftOut.length > 0 ? `${message}. Now taken off this list: save again for everyone else.` : message,
  }
}

/** The marks on a sheet, without some of the pupils. */
export const withoutPupils = <T>(marks: Record<string, T>, ids: ReadonlySet<string>): Record<string, T> =>
  Object.fromEntries(Object.entries(marks).filter(([id]) => !ids.has(id)))
