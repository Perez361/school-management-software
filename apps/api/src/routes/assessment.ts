// Continuous assessment (CA) and exam results.
//
// Grading, unchanged from the desktop app:
//   CA total   = sum(scores) / sum(max scores) × 50     (out of 50)
//   Exam       entered out of 100, counts half          (out of 50)
//   Total      = CA + exam / 2                          (out of 100)
//   Grade      A ≥ 80, B ≥ 70, C ≥ 60, D ≥ 50, E ≥ 40, else F
import type { Tx } from '@sms/db'
import { getGrade, getRemark } from '@sms/shared/grades'
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { sql } from 'kysely'
import { z } from 'zod'
import { writeAudit, type Actor } from '../lib/actor.js'
import { badRequest } from '../lib/errors.js'
import { idParams, mustExist, resolveTermId, softDelete, whyLeftOut } from '../lib/queries.js'

const round2 = (n: number) => Math.round(n * 100) / 100

export function computeResult(ca: number, exam: number) {
  const total = round2(ca + exam / 2)
  return { ca: round2(ca), exam: round2(exam), total, grade: getGrade(total), remark: getRemark(total) }
}

const assessmentFilter = z.object({
  classId: z.uuid().optional(),
  subjectId: z.uuid().optional(),
  studentId: z.uuid().optional(),
  termId: z.uuid().optional(),
})

/**
 * The class of each student among the given ids; refused if any is missing.
 * Changes that waited (`saveWhatFits`) may name pupils whose admission was
 * refused or who were deleted meanwhile: those are listed in `leftOut`, and
 * only refused if every one is missing.
 */
async function studentsById(tx: Tx, ids: string[], saveWhatFits = false) {
  const unique = [...new Set(ids)]
  const rows = await tx.selectFrom('students').select(['id', 'classId'])
    .where('id', 'in', unique).where('deletedAt', 'is', null).execute()
  const classOf = new Map(rows.map((r) => [r.id, r.classId]))
  const missing = unique.filter((id) => !classOf.has(id))
  const leftOut = await whyLeftOut(tx, missing)
  if (missing.length > 0 && !saveWhatFits) throw badRequest('One or more students were not found', { leftOut })
  if (missing.length > 0 && classOf.size === 0) throw badRequest('None of these students were found', { leftOut })
  return { classOf, leftOut }
}

const entryFields = {
  subjectId: z.uuid(),
  termId: z.uuid().optional(),
  assessmentType: z.string().trim().min(1).max(60),
  maxScore: z.number().positive().max(1000),
}

export const caEntriesInput = z.object({
  ...entryFields,
  /** id: set by a desktop that recorded the score offline (resending it is harmless). */
  entries: z.array(z.object({ id: z.uuid().optional(), studentId: z.uuid(), score: z.number().min(0) })).min(1).max(500),
})

/** Records one score type (e.g. "Class Test 1") for one or many students. */
export async function addCAEntries(tx: Tx, actor: Actor, input: z.infer<typeof caEntriesInput>, { saveWhatFits = false } = {}) {
  const { subjectId, assessmentType, maxScore } = input
  const termId = await resolveTermId(tx, input.termId)
  await mustExist(tx, 'subjects', subjectId, 'Subject')
  const { classOf, leftOut } = await studentsById(tx, input.entries.map((e) => e.studentId), saveWhatFits)
  const entries = input.entries.filter((e) => classOf.has(e.studentId))
  const over = entries.find((e) => e.score > maxScore)
  if (over) throw badRequest(`A score of ${over.score} is more than the maximum of ${maxScore}`)
  const rows = await tx.insertInto('caScoreEntries')
    .values(entries.map((e) => ({
      ...(e.id ? { id: e.id } : {}),
      schoolId: actor.schoolId, studentId: e.studentId, subjectId, termId, assessmentType, maxScore, score: e.score,
    })))
    .onConflict((oc) => oc.column('id').doNothing())
    .returning(['id', 'studentId', 'subjectId', 'termId', 'assessmentType', 'score', 'maxScore']).execute()
  await writeAudit(tx, actor, {
    action: 'ca.create', entity: 'ca_score_entries',
    data: { subjectId, termId, assessmentType, maxScore, count: rows.length },
  })
  return { rows, leftOut }
}

export const resultsInput = z.object({
  subjectId: z.uuid(),
  termId: z.uuid().optional(),
  entries: z.array(z.object({
    studentId: z.uuid(),
    ca: z.number().min(0).max(50),
    exam: z.number().min(0).max(100),
    /**
     * The result as the desktop last saw it (null: none yet). If it has
     * changed on the server since, the entry is a conflict and is not saved.
     */
    base: z.object({ ca: z.number(), exam: z.number() }).nullable().optional(),
  })).min(1).max(500),
})

export interface ResultConflict {
  studentId: string
  base: { ca: number; exam: number } | null
  server: { ca: number; exam: number } | null
  mine: { ca: number; exam: number }
}

/**
 * Saves results for one subject (creates or updates). Entries that conflict are
 * skipped and reported; with `saveWhatFits`, so are pupils not on the records.
 */
export async function saveResults(tx: Tx, actor: Actor, input: z.infer<typeof resultsInput>, { saveWhatFits = false } = {}) {
  const { subjectId } = input
  const termId = await resolveTermId(tx, input.termId)
  await mustExist(tx, 'subjects', subjectId, 'Subject')
  const { classOf, leftOut } = await studentsById(tx, input.entries.map((e) => e.studentId), saveWhatFits)
  const entries = input.entries.filter((e) => classOf.has(e.studentId))

  const conflicts: ResultConflict[] = []
  const toSave = []
  const withBase = entries.filter((e) => e.base !== undefined)
  const current = withBase.length === 0 ? [] : await tx.selectFrom('results').select(['studentId', 'ca', 'exam'])
    .where('subjectId', '=', subjectId).where('termId', '=', termId).where('deletedAt', 'is', null)
    .where('studentId', 'in', withBase.map((e) => e.studentId))
    // Two people saving at the same moment: the second waits, then sees the first one's scores.
    .orderBy('id').forUpdate().execute()
  for (const e of entries) {
    if (e.base !== undefined) {
      const now = current.find((c) => c.studentId === e.studentId) ?? null
      const same = now === null ? e.base === null
        : e.base !== null && now.ca === e.base.ca && now.exam === e.base.exam
      const alreadyMine = now !== null && now.ca === e.ca && now.exam === e.exam
      if (!same && !alreadyMine) {
        conflicts.push({ studentId: e.studentId, base: e.base, server: now && { ca: now.ca, exam: now.exam }, mine: { ca: e.ca, exam: e.exam } })
        continue
      }
    }
    toSave.push(e)
  }

  const saved = []
  for (const e of toSave) {
    const values = computeResult(e.ca, e.exam)
    const row = await tx.insertInto('results')
      .values({ schoolId: actor.schoolId, studentId: e.studentId, subjectId, termId, classId: classOf.get(e.studentId)!, ...values })
      .onConflict((oc) => oc.columns(['studentId', 'subjectId', 'termId']).where('deletedAt', 'is', null)
        .doUpdateSet({ ...values, classId: classOf.get(e.studentId)! }))
      .returning(['id', 'studentId', 'subjectId', 'termId', 'classId', 'ca', 'exam', 'total', 'grade', 'remark'])
      .executeTakeFirstOrThrow()
    saved.push(row)
  }
  if (saved.length > 0) {
    await writeAudit(tx, actor, {
      action: 'result.save', entity: 'results',
      data: { subjectId, termId, entries: toSave.map((e) => ({ studentId: e.studentId, ca: e.ca, exam: e.exam })) },
    })
  }
  return { saved, conflicts, leftOut }
}

export const assessmentRoutes: FastifyPluginAsyncZod = async (app) => {
  // ── CA score entries ─────────────────────────────────────────────────────

  app.get('/ca-entries', { config: { access: 'ca-scores' }, schema: { querystring: assessmentFilter } }, async (request) =>
    request.withSchool(async (tx) => {
      const { classId, subjectId, studentId } = request.query
      const termId = await resolveTermId(tx, request.query.termId)
      let query = tx.selectFrom('caScoreEntries as e')
        .innerJoin('students as s', 's.id', 'e.studentId')
        .innerJoin('subjects as sub', 'sub.id', 'e.subjectId')
        .select(['e.id', 'e.studentId', 's.name as studentName', 's.studentNo', 's.classId',
          'e.subjectId', 'sub.name as subjectName', 'e.termId', 'e.assessmentType', 'e.score', 'e.maxScore', 'e.createdAt'])
        .where('e.deletedAt', 'is', null).where('s.deletedAt', 'is', null)
        .where('e.termId', '=', termId)
      if (classId) query = query.where('s.classId', '=', classId)
      if (subjectId) query = query.where('e.subjectId', '=', subjectId)
      if (studentId) query = query.where('e.studentId', '=', studentId)
      return query.orderBy('s.name').orderBy('e.assessmentType').orderBy('e.createdAt').execute()
    }))

  // Record one score type (e.g. "Class Test 1") for a whole class at once.
  app.post('/ca-entries', {
    config: { access: 'ca-scores' },
    schema: { body: caEntriesInput },
  }, async (request, reply) => {
    const { rows: created } = await request.withSchool((tx) => addCAEntries(tx, request.staff(), request.body))
    return reply.status(201).send(created)
  })

  app.patch('/ca-entries/:id', {
    config: { access: 'ca-scores' },
    schema: { params: idParams, body: z.object({ score: z.number().min(0), maxScore: z.number().positive().max(1000).optional() }) },
  }, async (request) =>
    request.withSchool(async (tx) => {
      const current = await tx.selectFrom('caScoreEntries').select(['score', 'maxScore'])
        .where('id', '=', request.params.id).where('deletedAt', 'is', null).executeTakeFirst()
      if (!current) throw badRequest('Score entry not found')
      const maxScore = request.body.maxScore ?? current.maxScore
      if (request.body.score > maxScore) throw badRequest(`A score of ${request.body.score} is more than the maximum of ${maxScore}`)
      const row = await tx.updateTable('caScoreEntries').set({ score: request.body.score, maxScore })
        .where('id', '=', request.params.id)
        .returning(['id', 'studentId', 'subjectId', 'termId', 'assessmentType', 'score', 'maxScore']).executeTakeFirstOrThrow()
      await request.audit(tx, { action: 'ca.update', entity: 'ca_score_entries', entityId: row.id, data: { before: current, after: request.body } })
      return row
    }))

  app.delete('/ca-entries/:id', { config: { access: 'ca-scores' }, schema: { params: idParams } }, async (request, reply) => {
    await request.withSchool(async (tx) => {
      await softDelete(tx, 'caScoreEntries', request.params.id, 'Score entry')
      await request.audit(tx, { action: 'ca.delete', entity: 'ca_score_entries', entityId: request.params.id })
    })
    return reply.status(204).send()
  })

  // CA total (out of 50) per student and subject, calculated from the entries.
  app.get('/ca-scores', { config: { access: 'ca-scores' }, schema: { querystring: assessmentFilter } }, async (request) =>
    request.withSchool(async (tx) => {
      const { classId, subjectId, studentId } = request.query
      const termId = await resolveTermId(tx, request.query.termId)
      let query = tx.selectFrom('caScoreEntries as e')
        .innerJoin('students as s', 's.id', 'e.studentId')
        .select(['e.studentId', 's.name as studentName', 's.studentNo', 's.classId', 'e.subjectId', 'e.termId'])
        .select(sql<number>`round(sum(e.score) * 50.0 / nullif(sum(e.max_score), 0), 2)::float8`.as('caTotal'))
        .select(sql<number>`count(*)::int`.as('entryCount'))
        .where('e.deletedAt', 'is', null).where('s.deletedAt', 'is', null)
        .where('e.termId', '=', termId)
        .groupBy(['e.studentId', 's.name', 's.studentNo', 's.classId', 'e.subjectId', 'e.termId'])
      if (classId) query = query.where('s.classId', '=', classId)
      if (subjectId) query = query.where('e.subjectId', '=', subjectId)
      if (studentId) query = query.where('e.studentId', '=', studentId)
      return query.orderBy('s.name').execute()
    }))

  // ── Results ──────────────────────────────────────────────────────────────

  // allTerms=true (with a studentId) returns a student's whole history.
  app.get('/results', {
    config: { access: 'results' },
    schema: { querystring: assessmentFilter.extend({ allTerms: z.stringbool().optional() }) },
  }, async (request) =>
    request.withSchool(async (tx) => {
      const { classId, subjectId, studentId, allTerms } = request.query
      if (allTerms && !studentId) throw badRequest('allTerms needs a studentId')
      let query = tx.selectFrom('results as r')
        .innerJoin('students as s', 's.id', 'r.studentId')
        .innerJoin('subjects as sub', 'sub.id', 'r.subjectId')
        .innerJoin('classes as c', 'c.id', 'r.classId')
        .innerJoin('terms as t', 't.id', 'r.termId')
        .innerJoin('academicYears as y', 'y.id', 't.academicYearId')
        .select(['r.id', 'r.studentId', 's.name as studentName', 's.studentNo',
          'r.subjectId', 'sub.name as subjectName', 'sub.code as subjectCode',
          'r.classId', 'c.name as className', 'r.termId', 't.name as termName', 't.sequence as termSequence',
          'y.name as academicYearName', 'r.ca', 'r.exam', 'r.total', 'r.grade', 'r.remark', 'r.updatedAt'])
        .where('r.deletedAt', 'is', null).where('s.deletedAt', 'is', null)
      if (!allTerms) query = query.where('r.termId', '=', await resolveTermId(tx, request.query.termId))
      if (classId) query = query.where('r.classId', '=', classId)
      if (subjectId) query = query.where('r.subjectId', '=', subjectId)
      if (studentId) query = query.where('r.studentId', '=', studentId)
      return query.orderBy('y.name', 'desc').orderBy('t.sequence', 'desc').orderBy('s.name').orderBy('sub.name').execute()
    }))

  // Save results for one subject, for one or many students (creates or updates).
  app.put('/results', {
    config: { access: 'results' },
    schema: { body: resultsInput },
  }, async (request) =>
    request.withSchool(async (tx) => (await saveResults(tx, request.staff(), request.body)).saved))

  app.delete('/results/:id', { config: { access: 'results' }, schema: { params: idParams } }, async (request, reply) => {
    await request.withSchool(async (tx) => {
      await softDelete(tx, 'results', request.params.id, 'Result')
      await request.audit(tx, { action: 'result.delete', entity: 'results', entityId: request.params.id })
    })
    return reply.status(204).send()
  })
}
