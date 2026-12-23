/**
 * Two people changing the same thing. An edit says what the person changed and
 * what the form showed before; the server saves what nobody else changed
 * meanwhile, and answers with the rest: the conflicts (mergeEdit in the API's
 * sync.ts, and saveResults).
 */
export interface Score { ca: number; exam: number }

export interface FieldConflict { field: string; before?: unknown; server?: unknown; mine: unknown }
export interface ScoreConflict { studentId: string; base?: Score | null; server: Score | null; mine: Score }
/** One detail of a person, or one pupil's score: theirs is `server`. */
export type Conflict = FieldConflict | ScoreConflict

export const conflictKey = (c: Conflict) => ('field' in c ? c.field : c.studentId)

type Fields = Record<string, unknown>

/** Photos from before they were made smaller (lib/photo.ts) are too large to send along only to be compared. */
const canCompare = (v: unknown) => !(typeof v === 'string' && v.length > 400_000)

/** What the person changed: the fields that differ from what the form showed, and what they were. Null if nothing did. */
export function editOf(shown: object, input: object): { changes: Fields; before: Fields } | null {
  const changes: Fields = {}
  const before: Fields = {}
  for (const [field, value] of Object.entries(input)) {
    const was = (shown as Fields)[field] ?? null
    if (value === undefined || (value ?? null) === was) continue
    changes[field] = value
    if (canCompare(was)) before[field] = was
  }
  return Object.keys(changes).length > 0 ? { changes, before } : null
}

/**
 * The change that puts this person's version in place of the other one, for the
 * chosen conflicts only. It is compared with the version they were shown, so a
 * third person's change in between is not overwritten unseen.
 */
export function overwriting(payload: Fields, chosen: Conflict[]): Fields {
  if (Array.isArray(payload.entries)) {
    const scores = chosen.filter((c): c is ScoreConflict => 'studentId' in c)
    return { ...payload, entries: scores.map((c) => ({ studentId: c.studentId, ...c.mine, base: c.server })) }
  }
  const fields = chosen.filter((c): c is FieldConflict => 'field' in c)
  return {
    id: payload.id,
    changes: Object.fromEntries(fields.map((c) => [c.field, c.mine])),
    before: Object.fromEntries(fields.filter((c) => c.server !== undefined && canCompare(c.server)).map((c) => [c.field, c.server])),
  }
}
