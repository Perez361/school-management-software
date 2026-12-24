import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { z } from 'zod'
import { conflict, notFound } from '../lib/errors.js'
import { idParams, isoDate, optionalText, optionalEmail } from '../lib/queries.js'

export const schoolRoutes: FastifyPluginAsyncZod = async (app) => {
  // School profile + current term. Every staff member needs this (report
  // headers, term pickers), so it only requires sign-in.
  app.get('/school', async (request) =>
    request.withSchool(async (tx) => {
      const school = await tx.selectFrom('schools')
        .select(['id', 'code', 'name', 'motto', 'address', 'phone', 'email', 'logoUrl', 'timezone',
          'currency', 'status', 'trialEndsAt', 'reportNextTermName', 'reportNextTermFeeMinor'])
        .executeTakeFirstOrThrow()
      const currentTerm = await tx.selectFrom('terms as t')
        .innerJoin('academicYears as y', 'y.id', 't.academicYearId')
        .select(['t.id', 't.name', 't.sequence', 't.startsOn', 't.endsOn', 'y.id as academicYearId', 'y.name as academicYearName'])
        .where('t.isCurrent', '=', true).where('t.deletedAt', 'is', null)
        .executeTakeFirst()
      return { ...school, currentTerm: currentTerm ?? null }
    }))

  app.put('/school', {
    config: { access: 'settings' },
    schema: {
      body: z.object({
        name: z.string().trim().min(2).max(200),
        motto: optionalText(200),
        address: optionalText(),
        phone: optionalText(40),
        email: optionalEmail,
        reportNextTermName: optionalText(100),
        reportNextTermFeeMinor: z.number().int().min(0).default(0),
      }),
    },
  }, async (request) =>
    request.withSchool(async (tx) => {
      const school = await tx.updateTable('schools').set(request.body)
        .where('id', '=', request.staff().schoolId)
        .returning(['id', 'code', 'name', 'motto', 'address', 'phone', 'email', 'logoUrl',
          'reportNextTermName', 'reportNextTermFeeMinor'])
        .executeTakeFirstOrThrow()
      await request.audit(tx, { action: 'school.update', entity: 'schools', entityId: school.id, data: request.body })
      return school
    }))

  // ── Academic calendar ────────────────────────────────────────────────────

  app.get('/academic-years', async (request) =>
    request.withSchool(async (tx) => {
      const years = await tx.selectFrom('academicYears')
        .select(['id', 'name', 'startsOn', 'endsOn'])
        .where('deletedAt', 'is', null).orderBy('name', 'desc').execute()
      const terms = await tx.selectFrom('terms')
        .select(['id', 'academicYearId', 'name', 'sequence', 'startsOn', 'endsOn', 'isCurrent'])
        .where('deletedAt', 'is', null).orderBy('sequence').execute()
      return years.map((y) => ({ ...y, terms: terms.filter((t) => t.academicYearId === y.id) }))
    }))

  app.post('/academic-years', {
    config: { access: 'settings' },
    schema: {
      body: z.object({
        name: z.string().trim().regex(/^\d{4}\/\d{4}$/, 'Use the form 2026/2027'),
        startsOn: isoDate.nullish(),
        endsOn: isoDate.nullish(),
        termCount: z.number().int().min(1).max(4).default(3),
      }),
    },
  }, async (request, reply) => {
    const { termCount, ...year } = request.body
    const created = await request.withSchool(async (tx) => {
      const schoolId = request.staff().schoolId
      const row = await tx.insertInto('academicYears').values({ schoolId, ...year })
        .returning(['id', 'name', 'startsOn', 'endsOn']).executeTakeFirstOrThrow()
      const terms = await tx.insertInto('terms')
        .values(Array.from({ length: termCount }, (_, i) => ({
          schoolId, academicYearId: row.id, name: `Term ${i + 1}`, sequence: i + 1,
        })))
        .returning(['id', 'academicYearId', 'name', 'sequence', 'startsOn', 'endsOn', 'isCurrent']).execute()
      await request.audit(tx, { action: 'academic_year.create', entity: 'academic_years', entityId: row.id, data: request.body })
      return { ...row, terms }
    })
    return reply.status(201).send(created)
  })

  // Rename a term, set its dates, or make it the current term.
  app.patch('/terms/:id', {
    config: { access: 'settings' },
    schema: {
      params: idParams,
      body: z.object({
        name: z.string().trim().min(1).max(50).optional(),
        startsOn: isoDate.nullish(),
        endsOn: isoDate.nullish(),
        isCurrent: z.literal(true).optional(),
      }),
    },
  }, async (request) =>
    request.withSchool(async (tx) => {
      const { id } = request.params
      const { isCurrent, ...changes } = request.body
      const exists = await tx.selectFrom('terms').select('id')
        .where('id', '=', id).where('deletedAt', 'is', null).executeTakeFirst()
      if (!exists) throw notFound('Term')
      if (isCurrent) {
        await tx.updateTable('terms').set({ isCurrent: false })
          .where('isCurrent', '=', true).where('id', '<>', id).execute()
      }
      const term = await tx.updateTable('terms')
        .set({ ...changes, ...(isCurrent ? { isCurrent: true } : {}) })
        .where('id', '=', id)
        .returning(['id', 'academicYearId', 'name', 'sequence', 'startsOn', 'endsOn', 'isCurrent'])
        .executeTakeFirstOrThrow()
      if (term.startsOn && term.endsOn && term.endsOn <= term.startsOn) {
        throw conflict('The term must end after it starts')
      }
      await request.audit(tx, { action: 'term.update', entity: 'terms', entityId: id, data: request.body })
      return term
    }))
}
