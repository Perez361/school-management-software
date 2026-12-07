import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { z } from 'zod'
import { notFound } from '../lib/errors.js'
import { idParams, resolveTermId } from '../lib/queries.js'
import { loadReportCards } from '../lib/report-data.js'

export const reportRoutes: FastifyPluginAsyncZod = async (app) => {
  // Everything needed to print one student's terminal report (the same data
  // the background jobs use for a class or the whole school).
  app.get('/students/:id/report-card', {
    config: { access: 'reports' },
    schema: { params: idParams, querystring: z.object({ termId: z.uuid().optional() }) },
  }, async (request) =>
    request.withSchool(async (tx) => {
      const termId = await resolveTermId(tx, request.query.termId)
      const [card] = await loadReportCards(tx, termId, { studentIds: [request.params.id] })
      if (!card) throw notFound('Student')
      return card
    }))
}
