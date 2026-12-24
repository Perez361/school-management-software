// Continuous assessment (CA) and exam results. People enter CA scores and exam
// marks; everything else is worked out from them by lib/gradebook.ts, whenever
// either changes.
import type { Tx } from '@sms/db'
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { z } from 'zod'
import { writeAudit, type Actor } from '../lib/actor.js'
import { badRequest, notFound } from '../lib/errors.js'
import { caChanged, lockSheet, sheetFor, writeResults } from '../lib/gradebook.js'
import { idParams, mustExist, resolveTermId, softDelete, whyLeftOut } from '../lib/queries.js'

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
async function studentsById(tx: Tx, ids: string[], saveWhatFits: boolean) {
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
  /** id: chosen by the desktop, so sending a score twice can't add it twice. */
  entries: z.array(z.object({ id: z.uuid().optional(), studentId: z.uuid(), score: z.number().min(0) })).min(1).max(500),
})

/** Records one score type (e.g. "Class Test 1") for one or many students. */
export async function addCAEntries(tx: Tx, actor: Actor, input: z.infer<typeof caEntriesInput>, { saveWhatFits }: { saveWhatFits: boolean }) {
  const { subjectId, assessmentType, maxScore } = input
  const termId = await resolveTermId(tx, input.termId)
  await mustExist(tx, 'subjects', subjectId, 'Subject')
  const { classOf, leftOut } = await studentsById(tx, input.entries.map((e) => e.studentId), saveWhatFits)
  const entries = input.entries.filter((e) => classOf.has(e.studentId))
  const over = entries.find((e) => e.score > maxScore)
  if (over) throw badRequest(`A score of ${over.score} is more than the maximum of ${maxScore}`)
  await lockSheet(tx, { subjectId, termId })
  const rows = await tx.insertInto('caScoreEntries')
    .values(entries.map((e) => ({
      ...(e.id ? { id: e.id } : {}),
      schoolId: actor.schoolId, studentId: e.studentId, subjectId, termId, assessmentType, maxScore, score: e.score,
    })))
    .onConflict((oc) => oc.column('id').doNothing())
    .returning(['id', 'studentId', 'subjectId', 'termId', 'assessmentType', 'score', 'maxScore']).execute()
  const results = await caChanged(tx, actor.schoolId, { subjectId, termId }, [...new Set(entries.map((e) => e.studentId))])
  await writeAudit(tx, actor, {
    action: 'ca.create', entity: 'ca_score_entries',
    data: { subjectId, termId, assessmentType, maxScore, count: rows.length, ...(results.length > 0 ? { results } : {}) },
  })
  return { rows, leftOut }
}

/** Exam marks. (Desktops from before December 2026 also send a `ca`: it is ignored, the scores decide.) */
export const resultsInput = z.object({
  subjectId: z.uuid(),
  termId: z.uuid().optional(),
  entries: z.array(z.object({
    studentId: z.uuid(),
    exam: z.number().min(0).max(100),
    /**
     * The mark as the desktop last saw it (null: none yet). If it has
     * changed on the server since, the entry is a conflict and is not saved.
     */
    base: z.object({ exam: z.number() }).nullable().optional(),
  })).min(1).max(500),
})

export interface ResultConflict {
  studentId: string
  base: { exam: number } | null
  server: { exam: number } | null
  mine: { exam: number }
}

/**
 * Saves exam marks for one subject (creates or updates each result, with the CA
 * from the pupil's scores). Entries that conflict are skipped and reported;
 * with `saveWhatFits`, so are pupils not on the records.
 */
export async function saveResults(tx: Tx, actor: Actor, input: z.infer<typeof resultsInput>, { saveWhatFits }: { saveWhatFits: boolean }) {
  const { subjectId } = input
  const termId = await resolveTermId(tx, input.termId)
  await mustExist(tx, 'subjects', subjectId, 'Subject')
  const { classOf, leftOut } = await studentsById(tx, input.entries.map((e) => e.studentId), saveWhatFits)
  // One mark per pupil: the last one given.
  const entries = [...new Map(input.entries.map((e) => [e.studentId, e])).values()].filter((e) => classOf.has(e.studentId))

  // Two people saving at the same moment: the second waits, then sees the first one's marks.
  await lockSheet(tx, { subjectId, termId })
  const sheet = await sheetFor(tx, { subjectId, termId }, entries.map((e) => e.studentId))
  const conflicts: ResultConflict[] = []
  const toSave = []
  for (const { studentId, exam, base } of entries) {
    const now = sheet.saved.get(studentId)
    if (base !== undefined && now?.exam !== base?.exam && now?.exam !== exam) {
      conflicts.push({ studentId, base, server: now ? { exam: now.exam } : null, mine: { exam } })
      continue
    }
    toSave.push({ studentId, classId: classOf.get(studentId)!, ca: sheet.ca(studentId), exam })
  }

  await writeResults(tx, actor.schoolId, { subjectId, termId }, toSave)
  if (toSave.length > 0) {
    await writeAudit(tx, actor, {
      action: 'result.save', entity: 'results',
      data: { subjectId, termId, entries: toSave.map(({ studentId, ca, exam }) => ({ studentId, ca, exam })) },
    })
  }
  return { saved: toSave.length, conflicts, leftOut }
}

/** The sheet and pupil a CA score belongs to (they never change). */
async function sheetOfScore(tx: Tx, id: string) {
  const row = await tx.selectFrom('caScoreEntries').select(['subjectId', 'termId', 'studentId'])
    .where('id', '=', id).where('deletedAt', 'is', null).executeTakeFirst()
  if (!row) throw notFound('Score entry')
  return row
}

// New scores are saved through routes/sync.ts.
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

  app.patch('/ca-entries/:id', {
    config: { access: 'ca-scores' },
    schema: { params: idParams, body: z.object({ score: z.number().min(0), maxScore: z.number().positive().max(1000).optional() }) },
  }, async (request) =>
    request.withSchool(async (tx) => {
      const sheet = await sheetOfScore(tx, request.params.id)
      await lockSheet(tx, sheet)
      const current = await tx.selectFrom('caScoreEntries').select(['score', 'maxScore'])
        .where('id', '=', request.params.id).where('deletedAt', 'is', null).executeTakeFirst()
      if (!current) throw notFound('Score entry')
      const maxScore = request.body.maxScore ?? current.maxScore
      if (request.body.score > maxScore) throw badRequest(`A score of ${request.body.score} is more than the maximum of ${maxScore}`)
      const row = await tx.updateTable('caScoreEntries').set({ score: request.body.score, maxScore })
        .where('id', '=', request.params.id)
        .returning(['id', 'studentId', 'subjectId', 'termId', 'assessmentType', 'score', 'maxScore']).executeTakeFirstOrThrow()
      const results = await caChanged(tx, request.staff().schoolId, sheet, [sheet.studentId])
      await request.audit(tx, { action: 'ca.update', entity: 'ca_score_entries', entityId: row.id, data: { before: current, after: request.body, ...(results.length > 0 ? { results } : {}) } })
      return row
    }))

  app.delete('/ca-entries/:id', { config: { access: 'ca-scores' }, schema: { params: idParams } }, async (request, reply) => {
    await request.withSchool(async (tx) => {
      const sheet = await sheetOfScore(tx, request.params.id)
      await lockSheet(tx, sheet)
      await softDelete(tx, 'caScoreEntries', request.params.id, 'Score entry')
      const results = await caChanged(tx, request.staff().schoolId, sheet, [sheet.studentId])
      await request.audit(tx, { action: 'ca.delete', entity: 'ca_score_entries', entityId: request.params.id, ...(results.length > 0 ? { data: { results } } : {}) })
    })
    return reply.status(204).send()
  })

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
          'y.name as academicYearName', 'r.ca', 'r.exam', 'r.total', 'r.grade', 'r.remark'])
        .where('r.deletedAt', 'is', null).where('s.deletedAt', 'is', null)
      if (!allTerms) query = query.where('r.termId', '=', await resolveTermId(tx, request.query.termId))
      if (classId) query = query.where('r.classId', '=', classId)
      if (subjectId) query = query.where('r.subjectId', '=', subjectId)
      if (studentId) query = query.where('r.studentId', '=', studentId)
      return query.orderBy('y.name', 'desc').orderBy('t.sequence', 'desc').orderBy('s.name').orderBy('sub.name').execute()
    }))

  app.delete('/results/:id', { config: { access: 'results' }, schema: { params: idParams } }, async (request, reply) => {
    await request.withSchool(async (tx) => {
      await softDelete(tx, 'results', request.params.id, 'Result')
      await request.audit(tx, { action: 'result.delete', entity: 'results', entityId: request.params.id })
    })
    return reply.status(204).send()
  })
}
