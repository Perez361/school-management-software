// Every save made on a desktop that also works offline arrives here, whether
// someone is waiting at the form or it waited on the computer (docs/adr/0001).
// So does a new bill for one student, which works online only. There is no
// other route for these: a rule added here holds for all of them.
//
// Each change carries an id made on the desktop. Its outcome is stored with it
// in one transaction, so a change sent again (after a lost answer) gets its
// original answer instead of being applied twice. Changes run one by one; one
// failing does not stop the rest.
//
// Outcomes:
//   applied   saved. A register, CA scores or exam scores that waited may name
//             pupils who moved class or are not on the records: it saves for
//             everyone else and lists those pupils in `leftOut`.
//   conflict  someone changed the same thing meanwhile; the conflicting part
//             was NOT saved (the rest was). To put it in place of the other
//             version, send a new change compared with that version
//             (`before` / `base`). force: true overwrites whatever is there;
//             only desktops from before December 2026 use it.
//   rejected  not allowed or not valid (e.g. a payment above the balance)
//   failed    the server went wrong on this change. Nothing was saved or
//             stored: the same change can be sent again.
//
// atForm: someone is still at the form, so nothing is saved for only some of
// the pupils, and a refusal is not stored: they can correct it, or the same
// change can still be sent as one that waited.
import type { Database, Tx } from '@sms/db'
import type { LeftOut } from '@sms/shared/answers'
import { can, type Feature } from '@sms/shared/permissions'
import type { FastifyRequest } from 'fastify'
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { sql } from 'kysely'
import { z } from 'zod'
import { writeAudit, type Actor } from '../lib/actor.js'
import { AppError, asRefusal, badRequest, forbidden, notFound } from '../lib/errors.js'
import { notifyPaymentReceived, type Push } from '../lib/push.js'
import { mustExist } from '../lib/queries.js'
import { addCAEntries, caEntriesInput, resultsInput, saveResults } from './assessment.js'
import { attendanceInput, saveAttendance } from './attendance.js'
import { billStudent, invoiceInput, paymentInput, recordPayment } from './fees.js'
import { createParent, findParent, parentBody, updateParent } from './parents.js'
import { createStudent, findStudent, studentBody, studentChanges, updateStudent } from './students.js'

type Saved =
  | { status: 'applied'; result: unknown; leftOut?: LeftOut[] }
  | { status: 'conflict'; result: unknown; conflicts: unknown[]; leftOut?: LeftOut[] }
type Outcome = Saved | { status: 'rejected' | 'failed'; error: { code: string; message: string; details?: unknown } }

/** How a change reached the server. */
interface Arrival {
  /** Someone is still at the form (otherwise it waited on the computer). */
  atForm: boolean
  /** When it was made: now if someone is still at the form, and never later than now. */
  madeAt: Date
}

// ── Kinds of change ─────────────────────────────────────────────────────────

interface Kind<Input> {
  feature: Feature
  input: z.ZodType<Input>
  apply(tx: Tx, actor: Actor, input: Input, arrival: Arrival): Promise<Saved>
}
const kind = <Input>(definition: Kind<Input>) => definition

const applied = (result: unknown, leftOut: LeftOut[] = []): Saved =>
  ({ status: 'applied', result, ...(leftOut.length > 0 ? { leftOut } : {}) })
/** Applied, or a conflict when part of it was not saved. */
const settled = (result: unknown, conflicts: unknown[], leftOut: LeftOut[] = []): Saved =>
  (conflicts.length > 0 ? { ...applied(result, leftOut), status: 'conflict', conflicts } : applied(result, leftOut))

const withId = { id: z.uuid() }
const force = z.boolean().optional()

/** An edit: the changed fields, and what they were when the form was opened. */
const editOf = <T extends z.ZodTypeAny>(changes: T) => z.object({
  ...withId,
  changes,
  before: z.record(z.string(), z.unknown()).optional(),
  force,
})

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)

/**
 * Field-level merge for an edit. A field the person left as it was is not
 * their change, so it is ignored even with `force`. A changed field is applied
 * if the server still has the value the form started from (or already has the
 * new one); if someone else changed it meanwhile, it is a conflict.
 */
function mergeEdit(
  current: Record<string, unknown>,
  edit: { changes: Record<string, unknown>; before?: Record<string, unknown>; force?: boolean },
) {
  const apply: Record<string, unknown> = {}
  const conflicts: { field: string; before: unknown; server: unknown; mine: unknown }[] = []
  for (const [field, mine] of Object.entries(edit.changes)) {
    if (mine === undefined) continue
    const server = current[field]
    const known = edit.before !== undefined && field in edit.before
    const before = edit.before?.[field]
    if (known && same(mine, before)) continue
    if (edit.force || !known || same(server, before) || same(server, mine)) apply[field] = mine
    else conflicts.push({ field, before, server, mine })
  }
  return { apply, conflicts, unchanged: Object.keys(apply).length === 0 }
}

/** The row being edited, locked so two edits at once are compared one after the other. */
async function editedRow(tx: Tx, table: 'students' | 'parents', id: string, what: string) {
  const row = await tx.selectFrom(table).selectAll()
    .where('id', '=', id).where('deletedAt', 'is', null).forUpdate().executeTakeFirst()
  if (!row) throw notFound(what)
  return row as Record<string, unknown>
}

const KINDS = {
  'attendance.save': kind({
    feature: 'attendance',
    input: attendanceInput,
    async apply(tx, actor, input, { atForm, madeAt }) {
      const { leftOut, ...result } = await saveAttendance(tx, actor, input, { saveWhatFits: !atForm, takenAt: madeAt })
      return applied(result, leftOut)
    },
  }),
  'ca.add': kind({
    feature: 'ca-scores',
    input: caEntriesInput,
    async apply(tx, actor, input, { atForm }) {
      const { rows, leftOut } = await addCAEntries(tx, actor, input, { saveWhatFits: !atForm })
      return applied(rows, leftOut)
    },
  }),
  'result.save': kind({
    feature: 'results',
    input: resultsInput.extend({ force }),
    async apply(tx, actor, { force: overwrite, ...input }, { atForm }) {
      const entries = overwrite ? input.entries.map(({ base: _base, ...e }) => e) : input.entries
      const { saved, conflicts, leftOut } = await saveResults(tx, actor, { ...input, entries }, { saveWhatFits: !atForm })
      return settled({ saved }, conflicts, leftOut)
    },
  }),
  'student.create': kind({
    feature: 'students:write',
    input: studentBody.extend(withId),
    apply: async (tx, actor, input) => applied(await createStudent(tx, actor, input)),
  }),
  'student.update': kind({
    feature: 'students:write',
    input: editOf(studentChanges),
    async apply(tx, actor, edit) {
      const { apply, conflicts, unchanged } = mergeEdit(await editedRow(tx, 'students', edit.id, 'Student'), edit)
      return settled(unchanged ? await findStudent(tx, edit.id) : await updateStudent(tx, actor, edit.id, apply), conflicts)
    },
  }),
  'parent.create': kind({
    feature: 'parents',
    input: parentBody.extend(withId),
    apply: async (tx, actor, input) => applied(await createParent(tx, actor, input)),
  }),
  'parent.update': kind({
    feature: 'parents',
    input: editOf(parentBody.partial()),
    async apply(tx, actor, edit) {
      const { apply, conflicts, unchanged } = mergeEdit(await editedRow(tx, 'parents', edit.id, 'Parent'), edit)
      return settled(unchanged ? await findParent(tx, edit.id) : await updateParent(tx, actor, edit.id, apply), conflicts)
    },
  }),
  /** Works online only: the desktop never leaves a new bill waiting. */
  'invoice.create': kind({
    feature: 'billing',
    input: invoiceInput.extend(withId),
    apply: async (tx, actor, input) => applied(await billStudent(tx, actor, input)),
  }),
  'payment.record': kind({
    feature: 'billing',
    input: paymentInput.extend(withId),
    apply: async (tx, actor, input, { atForm }) => applied(await recordPayment(tx, actor, { ...input, isProvisional: !atForm })),
  }),
  /**
   * Money taken while the change waited, which the server then refused and was
   * handed back to the payer: recorded so it is accounted for ("cash can't
   * vanish"). The pupil may no longer be on the records, so it is not checked.
   */
  'payment.handBack': kind({
    feature: 'billing',
    input: z.object({
      studentId: z.uuid(),
      amountMinor: z.number().int().positive(),
      /** The refused payment's change. */
      refusedOpId: z.uuid().optional(),
      /** Why the server refused the payment. */
      reason: z.string().trim().max(500).optional(),
      note: z.string().trim().max(500).optional(),
    }),
    async apply(tx, actor, { studentId, ...data }) {
      await writeAudit(tx, actor, { action: 'payment.cash_handed_back', entity: 'students', entityId: studentId, data })
      return applied({ recorded: true })
    },
  }),
  /** A refused payment that was the same money as one already recorded: also accounted for. */
  'payment.alreadyRecorded': kind({
    feature: 'billing',
    input: z.object({
      /** The payment that was already recorded. */
      paymentId: z.uuid(),
      amountMinor: z.number().int().positive(),
      /** The refused payment's change. */
      refusedOpId: z.uuid().optional(),
    }),
    async apply(tx, actor, { paymentId, ...data }) {
      await mustExist(tx, 'payments', paymentId, 'Payment')
      await writeAudit(tx, actor, { action: 'payment.already_recorded', entity: 'payments', entityId: paymentId, data })
      return applied({ recorded: true })
    },
  }),
}

// ── Applying one change ─────────────────────────────────────────────────────

interface Change extends Arrival {
  opId: string
  type: string
  payload: unknown
  deviceId: string | null
}

/** Checks the person's access and the values, then applies it. Refusals are thrown. */
async function apply(tx: Tx, actor: Actor, change: Change): Promise<Saved> {
  if (!Object.hasOwn(KINDS, change.type)) throw badRequest(`Unknown change type: ${change.type}`)
  const definition = KINDS[change.type as keyof typeof KINDS] as Kind<unknown>
  if (!can(actor.role, definition.feature)) throw forbidden('You do not have access to make this change')
  const parsed = definition.input.safeParse(change.payload)
  if (!parsed.success) {
    throw new AppError('validation', 'Some fields are missing or not valid',
      parsed.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message })))
  }
  return definition.apply(tx, actor, parsed.data, change)
}

/**
 * The stored answer to a change the server already dealt with. Copies of the
 * same change that arrive together wait for each other here, so the second one
 * finds the first one's answer.
 */
async function storedAnswer(tx: Tx, opId: string) {
  await sql`select pg_advisory_xact_lock(hashtextextended(${`change:${opId}`}, 0))`.execute(tx)
  const row = await tx.selectFrom('syncOperations').select(['status', 'result']).where('opId', '=', opId).executeTakeFirst()
  return row && { ...(row.result as object), status: row.status as Outcome['status'], replayed: true as const }
}

/** Embedded photos (up to 750 KB each) are left out of the stored answer. */
const withoutPhotos = (_key: string, value: unknown) =>
  (typeof value === 'string' && value.startsWith('data:image/') ? undefined : value)

async function store(tx: Tx, actor: Actor, change: Change, { status, ...rest }: Outcome) {
  await tx.insertInto('syncOperations').values({
    opId: change.opId, schoolId: actor.schoolId, userId: actor.userId, deviceId: change.deviceId,
    opType: change.type, status, result: JSON.stringify(rest, withoutPhotos), madeAt: change.madeAt,
  }).execute()
}

/** Applies a change once. Throws only when the database can't be reached, so the whole request is tried again. */
async function settle(request: FastifyRequest, change: Change): Promise<Outcome & { replayed?: true }> {
  const actor = request.staff()
  try {
    // Applied and stored in one transaction, so a crash can't apply it twice.
    return await request.withSchool(async (tx) => {
      const stored = await storedAnswer(tx, change.opId)
      if (stored) return stored as Outcome & { replayed: true }
      const outcome = await apply(tx, actor, change)
      await store(tx, actor, change, outcome)
      return outcome
    })
  } catch (err) {
    const refusal = asRefusal(err)
    if (!refusal) {
      // Something unexpected. If the database still answers, it is this change
      // that fails and the others can go on; otherwise this throws too.
      await request.withSchool((tx) => sql`select 1`.execute(tx))
      request.log.error({ err, opId: change.opId, type: change.type }, 'a change failed')
      return { status: 'failed', error: { code: 'internal', message: 'Something went wrong on the server while saving this' } }
    }
    const { code, message, details } = refusal
    const outcome: Outcome = { status: 'rejected', error: { code, message, ...(details ? { details } : {}) } }
    if (change.atForm) return outcome
    return request.withSchool(async (tx) => {
      const stored = await storedAnswer(tx, change.opId)
      if (stored) return stored as Outcome & { replayed: true }
      await store(tx, actor, change, outcome)
      return outcome
    })
  }
}

export const syncRoutes: FastifyPluginAsyncZod<{ db: Database; push: Push }> = async (app, { db, push }) => {
  app.post('/sync/push', {
    schema: {
      body: z.object({
        deviceId: z.uuid().optional(),
        operations: z.array(z.object({
          opId: z.uuid(),
          type: z.string(),
          payload: z.unknown(),
          madeAt: z.iso.datetime({ offset: true }).optional(),
          atForm: z.boolean().default(false),
        })).min(1).max(100),
      }),
    },
  }, async (request) => {
    const { deviceId: givenDevice, operations } = request.body

    // Only link a device that belongs to this school.
    const deviceId = givenDevice
      ? (await request.withSchool((tx) => tx.selectFrom('devices').select('id').where('id', '=', givenDevice).executeTakeFirst()))?.id ?? null
      : null

    const results = []
    for (const { madeAt, ...op } of operations) {
      const now = Date.now()
      const outcome = await settle(request, {
        ...op, deviceId, madeAt: new Date(madeAt && !op.atForm ? Math.min(Date.parse(madeAt), now) : now),
      })
      // Told once, when it is recorded: not again when the answer is.
      if (op.type === 'payment.record' && outcome.status === 'applied' && !outcome.replayed) {
        void notifyPaymentReceived(db, push, (outcome.result as { id: string }).id)
      }
      results.push({ opId: op.opId, ...outcome })
    }
    return { results }
  })
}
