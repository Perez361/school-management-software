// Reports built in the background (Phase 7): report cards and fee statements
// for a class or the whole school, and publishing a term's results (every
// student's report card, kept for the parents' app).
import type { Database } from '@sms/db'
import { can } from '@sms/shared/permissions'
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { z } from 'zod'
import { badRequest, forbidden, notFound } from '../lib/errors.js'
import { marksChangedSince } from '../lib/published-results.js'
import { idParams, mustExist, resolveTermId } from '../lib/queries.js'
import { enqueueReportJob, KEEP_FILES_DAYS } from '../lib/report-jobs.js'
import type { FileStorage } from '../lib/storage.js'

export interface ReportJobRouteOptions {
  db: Database
  storage: FileStorage
  /** Called after a job is added, so a worker in this process starts on it at once. */
  onQueued: () => void
}

const jobColumns = ['id', 'kind', 'status', 'termId', 'classId', 'progress', 'total', 'fileName', 'fileSize', 'error', 'createdAt', 'finishedAt'] as const

export const reportJobRoutes: FastifyPluginAsyncZod<ReportJobRouteOptions> = async (app, { storage, onQueued }) => {
  const reports = { access: 'reports' as const }
  const admins = { access: 'settings' as const }

  app.post('/reports/jobs', {
    config: reports,
    schema: {
      body: z.object({
        kind: z.enum(['report_cards', 'fee_statements']),
        termId: z.uuid().optional(),
        /** Leave out for the whole school. */
        classId: z.uuid().nullish(),
      }),
    },
  }, async (request, reply) => {
    const auth = request.staff()
    if (request.body.kind === 'fee_statements' && !can(auth.role, 'billing')) throw forbidden()
    const job = await request.withSchool(async (tx) => {
      const termId = await resolveTermId(tx, request.body.termId)
      if (request.body.classId) await mustExist(tx, 'classes', request.body.classId, 'Class')
      const created = await enqueueReportJob(tx, { schoolId: auth.schoolId, kind: request.body.kind, termId, classId: request.body.classId, requestedBy: auth.userId })
      await request.audit(tx, { action: 'report.request', entity: 'report_jobs', entityId: created.id, data: { kind: request.body.kind, classId: request.body.classId ?? null } })
      return tx.selectFrom('reportJobs').select([...jobColumns]).where('id', '=', created.id).executeTakeFirstOrThrow()
    })
    onQueued()
    return reply.status(202).send(job)
  })

  /** The school's recent report jobs, newest first (publishing jobs included). */
  app.get('/reports/jobs', { config: reports }, async (request) =>
    request.withSchool((tx) => tx.selectFrom('reportJobs as j')
      .innerJoin('terms as t', 't.id', 'j.termId')
      .leftJoin('classes as c', 'c.id', 'j.classId')
      .select(jobColumns.map((c) => `j.${c}` as const))
      .select(['t.name as termName', 'c.name as className'])
      .where('j.deletedAt', 'is', null)
      .orderBy('j.createdAt', 'desc').limit(20).execute()))

  app.get('/reports/jobs/:id/file', { config: reports, schema: { params: idParams } }, async (request, reply) => {
    const job = await request.withSchool((tx) => tx.selectFrom('reportJobs').select(['kind', 'status', 'fileKey', 'fileName'])
      .where('id', '=', request.params.id).where('deletedAt', 'is', null).executeTakeFirst())
    if (!job) throw notFound('Report')
    if (job.kind === 'fee_statements' && !can(request.staff().role, 'billing')) throw forbidden()
    if (job.status === 'expired') throw notFound(`Report file (files are kept ${KEEP_FILES_DAYS} days; generate it again)`)
    if (job.status !== 'done' || !job.fileKey) throw badRequest('This report is not ready yet')
    const bytes = await storage.get(job.fileKey)
    if (!bytes) throw notFound('Report file (generate it again)')
    return reply
      .type('application/pdf')
      .header('content-disposition', `attachment; filename="${(job.fileName ?? 'report.pdf').replace(/"/g, '')}"`)
      .send(Buffer.from(bytes))
  })

  // ── Publishing a term's results (administrators) ─────────────────────────

  app.get('/terms/:id/publication', { config: reports, schema: { params: idParams } }, async (request) =>
    request.withSchool(async (tx) => {
      const term = await tx.selectFrom('terms').select(['id', 'resultsPublishedAt'])
        .where('id', '=', request.params.id).where('deletedAt', 'is', null).executeTakeFirst()
      if (!term) throw notFound('Term')
      const cards = await tx.selectFrom('studentReportCards').select((eb) => eb.fn.countAll<number>().as('n'))
        .where('termId', '=', term.id).where('deletedAt', 'is', null).executeTakeFirstOrThrow()
      const job = await tx.selectFrom('reportJobs').select(['id', 'status', 'progress', 'total', 'error', 'createdAt', 'finishedAt'])
        .where('termId', '=', term.id).where('kind', '=', 'publish_report_cards').where('deletedAt', 'is', null)
        .orderBy('createdAt', 'desc').limit(1).executeTakeFirst()
      const changedMarks = term.resultsPublishedAt ? await marksChangedSince(tx, term.id) : 0
      return { termId: term.id, publishedAt: term.resultsPublishedAt, reportCards: Number(cards.n), changedMarks, job: job ?? null }
    }))

  app.post('/terms/:id/publish-results', { config: admins, schema: { params: idParams } }, async (request, reply) => {
    const auth = request.staff()
    const job = await request.withSchool(async (tx) => {
      const term = await tx.selectFrom('terms').select('id').where('id', '=', request.params.id).where('deletedAt', 'is', null).executeTakeFirst()
      if (!term) throw notFound('Term')
      const hasResults = await tx.selectFrom('results').select('id').where('termId', '=', term.id).where('deletedAt', 'is', null).limit(1).executeTakeFirst()
      if (!hasResults) throw badRequest('There are no results for this term yet.')
      await tx.updateTable('terms').set({ resultsPublishedAt: new Date(), resultsPublishedBy: auth.userId }).where('id', '=', term.id).execute()
      const created = await enqueueReportJob(tx, { schoolId: auth.schoolId, kind: 'publish_report_cards', termId: term.id, requestedBy: auth.userId })
      await request.audit(tx, { action: 'results.publish', entity: 'terms', entityId: term.id })
      return created
    })
    onQueued()
    return reply.status(202).send(job)
  })

  app.post('/terms/:id/unpublish-results', { config: admins, schema: { params: idParams } }, async (request) =>
    request.withSchool(async (tx) => {
      const term = await tx.updateTable('terms').set({ resultsPublishedAt: null, resultsPublishedBy: null })
        .where('id', '=', request.params.id).where('deletedAt', 'is', null).returning('id').executeTakeFirst()
      if (!term) throw notFound('Term')
      await request.audit(tx, { action: 'results.unpublish', entity: 'terms', entityId: term.id })
      return { termId: term.id, publishedAt: null }
    }))
}
