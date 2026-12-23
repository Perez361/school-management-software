// Changes made on a desktop while offline, sent in when it reconnects.
//
// Each operation carries an id generated on the desktop. The outcome is
// stored, so a resent operation (after a dropped connection) gets its
// original answer instead of being applied twice. Operations run one by one,
// each in its own transaction; one failing does not stop the rest.
//
// Outcomes:
//   applied   saved. A register, CA scores or exam scores naming pupils who
//             moved class or are not on the records save for everyone else,
//             and list those pupils in `leftOut` ("save what fits").
//   conflict  someone changed the same thing meanwhile; the conflicting part
//             was NOT saved (the rest was). Resend with force: true to
//             overwrite after the user reviewed it.
//   rejected  not allowed or not valid (e.g. a payment above the balance)
import type { Database, Tx } from '@sms/db'
import { can, type Feature } from '@sms/shared/permissions'
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { z } from 'zod'
import { writeAudit, type Actor } from '../lib/actor.js'
import { AppError } from '../lib/errors.js'
import type { LeftOut } from '../lib/queries.js'
import { addCAEntries, caEntriesInput, resultsInput, saveResults } from './assessment.js'
import { attendanceInput, saveAttendance } from './attendance.js'
import { recordPayment, paymentInput } from './fees.js'
import { createParent, parentBody, updateParent } from './parents.js'
import { createStudent, studentBody, studentChanges, updateStudent } from './students.js'

type Outcome =
  | { status: 'applied'; result: unknown; leftOut?: LeftOut[] }
  | { status: 'conflict'; result: unknown; conflicts: unknown[]; leftOut?: LeftOut[] }
  | { status: 'rejected'; error: { code: string; message: string; details?: unknown } }

/** Only says who was left out when someone was. */
const withLeftOut = (leftOut: LeftOut[]) => (leftOut.length > 0 ? { leftOut } : {})

/**
 * Cash taken offline that the server refused, then handed back to the payer:
 * recorded so the money is accounted for ("cash can't vanish"). The pupil may
 * no longer be on the records, so it is not checked.
 */
const handBackInput = z.object({
  studentId: z.uuid(),
  amountMinor: z.number().int().positive(),
  /** The refused payment's change. */
  refusedOpId: z.uuid().optional(),
  /** Why the server refused the payment. */
  reason: z.string().trim().max(500).optional(),
  note: z.string().trim().max(500).optional(),
})

const force = z.boolean().optional()

/** Offline edit: the changed fields, and what they were when the desktop last saw them. */
const editOf = <T extends z.ZodTypeAny>(changes: T) => z.object({
  id: z.uuid(),
  changes,
  before: z.record(z.string(), z.unknown()).optional(),
  force,
})

const OPERATIONS = {
  'attendance.save': { feature: 'attendance', schema: attendanceInput },
  'ca.add': { feature: 'ca-scores', schema: caEntriesInput },
  'result.save': { feature: 'results', schema: resultsInput.extend({ force }) },
  'student.create': { feature: 'students:write', schema: studentBody.extend({ id: z.uuid() }) },
  'student.update': { feature: 'students:write', schema: editOf(studentChanges) },
  'parent.create': { feature: 'parents', schema: parentBody.extend({ id: z.uuid() }) },
  'parent.update': { feature: 'parents', schema: editOf(parentBody.partial()) },
  'payment.record': { feature: 'billing', schema: paymentInput.extend({ id: z.uuid() }) },
  'payment.handBack': { feature: 'billing', schema: handBackInput },
} satisfies Record<string, { feature: Feature; schema: z.ZodTypeAny }>

type OpType = keyof typeof OPERATIONS

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)

/**
 * Field-level merge for an offline edit: a field is applied if the server
 * still has the value the desktop started from (or already has the new
 * value). Fields someone else changed meanwhile are conflicts.
 */
async function mergeEdit(
  current: Record<string, unknown> | undefined,
  edit: { changes: Record<string, unknown>; before?: Record<string, unknown>; force?: boolean },
) {
  const apply: Record<string, unknown> = {}
  const conflicts: { field: string; before: unknown; server: unknown; mine: unknown }[] = []
  for (const [field, mine] of Object.entries(edit.changes)) {
    if (mine === undefined) continue
    const server = current?.[field]
    if (edit.force || !edit.before || !(field in edit.before) || same(server, edit.before[field]) || same(server, mine)) {
      apply[field] = mine
    } else {
      conflicts.push({ field, before: edit.before[field], server, mine })
    }
  }
  return { apply, conflicts }
}

async function run(tx: Tx, actor: Actor, type: OpType, payload: any): Promise<Outcome> {
  switch (type) {
    case 'attendance.save': {
      const { saved, leftOut } = await saveAttendance(tx, actor, payload, { saveWhatFits: true })
      return { status: 'applied', result: { saved }, ...withLeftOut(leftOut) }
    }
    case 'ca.add': {
      const { rows, leftOut } = await addCAEntries(tx, actor, payload, { saveWhatFits: true })
      return { status: 'applied', result: rows, ...withLeftOut(leftOut) }
    }
    case 'result.save': {
      const { force: overwrite, ...input } = payload
      const entries = overwrite ? input.entries.map(({ base: _b, ...e }: { base?: unknown }) => e) : input.entries
      const { saved, conflicts, leftOut } = await saveResults(tx, actor, { ...input, entries }, { saveWhatFits: true })
      return conflicts.length > 0
        ? { status: 'conflict', result: { saved }, conflicts, ...withLeftOut(leftOut) }
        : { status: 'applied', result: { saved }, ...withLeftOut(leftOut) }
    }
    case 'payment.handBack': {
      const { studentId, amountMinor, refusedOpId, reason, note } = payload
      await writeAudit(tx, actor, {
        action: 'payment.cash_handed_back', entity: 'students', entityId: studentId,
        data: { amountMinor, refusedOpId, reason, note },
      })
      return { status: 'applied', result: { recorded: true } }
    }
    case 'student.create':
      return { status: 'applied', result: await createStudent(tx, actor, payload) }
    case 'parent.create':
      return { status: 'applied', result: await createParent(tx, actor, payload) }
    case 'student.update':
    case 'parent.update': {
      const table = type === 'student.update' ? 'students' : 'parents'
      const current = await tx.selectFrom(table).selectAll()
        .where('id', '=', payload.id).where('deletedAt', 'is', null).executeTakeFirst() as Record<string, unknown> | undefined
      if (!current) throw new AppError('not_found', type === 'student.update' ? 'Student not found' : 'Parent not found')
      const { apply, conflicts } = await mergeEdit(current, payload)
      const result = Object.keys(apply).length === 0 ? null
        : type === 'student.update'
          ? await updateStudent(tx, actor, payload.id, apply)
          : await updateParent(tx, actor, payload.id, apply)
      return conflicts.length > 0 ? { status: 'conflict', result, conflicts } : { status: 'applied', result }
    }
    case 'payment.record':
      // Cash taken offline: the receipt was provisional until now.
      return { status: 'applied', result: await recordPayment(tx, actor, { ...payload, isProvisional: true }) }
  }
}

function rejection(err: unknown): Outcome {
  if (err instanceof AppError) {
    return { status: 'rejected', error: { code: err.code, message: err.message, ...(err.details ? { details: err.details } : {}) } }
  }
  const pg = err as { code?: string; message?: string }
  if (pg.code === '23505') return { status: 'rejected', error: { code: 'conflict', message: 'That record already exists' } }
  if (pg.code === '23503') return { status: 'rejected', error: { code: 'conflict', message: 'This refers to a record that does not exist' } }
  if (pg.code?.startsWith('22') || pg.code === '23514') return { status: 'rejected', error: { code: 'validation', message: 'Some values are not valid' } }
  throw err
}

export const syncRoutes: FastifyPluginAsyncZod<{ db: Database }> = async (app, { db }) => {
  app.post('/sync/push', {
    schema: {
      body: z.object({
        deviceId: z.uuid().optional(),
        operations: z.array(z.object({
          opId: z.uuid(),
          type: z.string(),
          payload: z.unknown(),
          madeAt: z.iso.datetime({ offset: true }).optional(),
        })).min(1).max(100),
      }),
    },
  }, async (request) => {
    const actor = request.staff()
    const { deviceId: givenDevice, operations } = request.body

    // Only link a device that belongs to this school.
    const deviceId = givenDevice
      ? (await request.withSchool((tx) => tx.selectFrom('devices').select('id').where('id', '=', givenDevice).executeTakeFirst()))?.id ?? null
      : null

    const results = []
    for (const op of operations) {
      const previous = await request.withSchool((tx) =>
        tx.selectFrom('syncOperations').select(['status', 'result']).where('opId', '=', op.opId).executeTakeFirst())
      if (previous) {
        results.push({ opId: op.opId, ...(previous.result as object), status: previous.status, replayed: true })
        continue
      }

      let outcome: Outcome
      const definition = OPERATIONS[op.type as OpType]
      if (!definition) {
        outcome = { status: 'rejected', error: { code: 'bad_request', message: `Unknown change type: ${op.type}` } }
      } else if (!can(actor.role, definition.feature)) {
        outcome = { status: 'rejected', error: { code: 'forbidden', message: 'You do not have access to make this change' } }
      } else {
        const parsed = definition.schema.safeParse(op.payload)
        if (!parsed.success) {
          outcome = {
            status: 'rejected',
            error: {
              code: 'validation', message: 'Some fields are missing or not valid',
              details: parsed.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message })),
            },
          }
        } else {
          // Apply and record in one transaction, so a crash can't apply twice.
          try {
            outcome = await request.withSchool(async (tx) => {
              const result = await run(tx, actor, op.type as OpType, parsed.data)
              await record(tx, result)
              return result
            })
            results.push({ opId: op.opId, ...outcome })
            continue
          } catch (err) {
            outcome = rejection(err)
          }
        }
      }
      try {
        await request.withSchool((tx) => record(tx, outcome))
      } catch (err) {
        // The same operation arrived twice at once and the other copy won: report its outcome.
        if ((err as { code?: string }).code !== '23505') throw err
        const stored = await request.withSchool((tx) =>
          tx.selectFrom('syncOperations').select(['status', 'result']).where('opId', '=', op.opId).executeTakeFirstOrThrow())
        results.push({ opId: op.opId, ...(stored.result as object), status: stored.status, replayed: true })
        continue
      }
      results.push({ opId: op.opId, ...outcome })

      async function record(tx: Tx, result: Outcome) {
        const { status, ...rest } = result
        await tx.insertInto('syncOperations').values({
          opId: op.opId, schoolId: actor.schoolId, userId: actor.userId, deviceId,
          opType: op.type, status, result: JSON.stringify(rest),
          madeAt: op.madeAt ? new Date(op.madeAt) : null,
        }).execute()
      }
    }
    return { results }
  })
}
