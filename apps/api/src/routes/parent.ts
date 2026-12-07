// What a signed-in parent sees in the parents' app (Phase 8): their children
// (in any school), each child's attendance, published results and report
// cards, fees and paying them online, and notices from the schools.
//
// Parents are not in any one school, so every request first proves the
// student is this parent's child (myChild), then reads that child's school
// through withSchool (row-level security still applies).
import { createHmac, timingSafeEqual } from 'node:crypto'
import type { Database, Tx } from '@sms/db'
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { sql } from 'kysely'
import { z } from 'zod'
import { FEE_PRICING } from '../fee-pricing.js'
import { AppError, notFound } from '../lib/errors.js'
import { activePayoutAccount, feeCheckoutInput, settleFeeCheckout, startFeeCheckout } from '../lib/fee-payments.js'
import type { Paystack } from '../lib/paystack.js'
import { notifyPaymentReceived, type Push } from '../lib/push.js'
import { idParams } from '../lib/queries.js'
import { loadReportCards } from '../lib/report-data.js'
import type { FileStorage } from '../lib/storage.js'
import { linkParentRecords } from './parent-auth.js'

export interface ParentAppRouteOptions {
  db: Database
  paystack: Paystack | null
  storage: FileStorage
  push: Push
  publicUrl: string | null
  /** Signs the short-lived report card links. */
  linkSecret: string
}

const parentOnly = { access: 'parent' as const }
const LINK_SECONDS = 5 * 60
const childParams = z.object({ id: z.uuid() })

interface Child { id: string; schoolId: string; classId: string; name: string }

export const parentAppRoutes: FastifyPluginAsyncZod<ParentAppRouteOptions> = async (app, { db, paystack, storage, push, publicUrl, linkSecret }) => {
  const sign = (payload: string) => createHmac('sha256', linkSecret).update(`report-card:${payload}`).digest('hex')

  /** The student, if it is this parent's child in a school that is open; else 404. */
  async function myChild(userId: string, studentId: string): Promise<Child> {
    const child = await db.withBypass((tx) => childrenQuery(tx, userId).where('s.id', '=', studentId)
      .select(['s.id', 's.schoolId', 's.classId', 's.name']).executeTakeFirst())
    if (!child) throw notFound('Child')
    return child
  }

  // ── The parent and their children ────────────────────────────────────────

  app.get('/parent/me', { config: parentOnly }, async (request) => {
    const userId = request.parentUserId()
    return db.withBypass(async (tx) => {
      const user = await tx.selectFrom('users').select(['id', 'name', 'phone']).where('id', '=', userId).executeTakeFirstOrThrow()
      // Children added since the last sign-in appear without signing in again.
      if (user.phone) await linkParentRecords(tx, userId, user.phone)
      const children = await childrenQuery(tx, userId)
        .innerJoin('classes as c', 'c.id', 's.classId')
        .select(['s.id', 's.name', 's.studentNo', 's.gender', 's.photoUrl', 'c.name as className',
          'sc.id as schoolId', 'sc.name as schoolName', 'sc.code as schoolCode', 'sc.logoUrl as schoolLogoUrl'])
        .orderBy('s.name').execute()
      return { parent: user, children }
    })
  })

  /** A child at a glance: this term's attendance, fees owed, the latest published results. */
  app.get('/parent/children/:id', { config: parentOnly, schema: { params: childParams } }, async (request) => {
    const child = await myChild(request.parentUserId(), request.params.id)
    return db.withSchool(child.schoolId, async (tx) => {
      const term = await tx.selectFrom('terms as t').innerJoin('academicYears as y', 'y.id', 't.academicYearId')
        .select(['t.id', 't.name', 'y.name as academicYear']).where('t.isCurrent', '=', true).where('t.deletedAt', 'is', null).executeTakeFirst()
      const attendance = term ? await attendanceCounts(tx, child.id, term.id) : null
      const owed = await tx.selectFrom('invoiceBalances').select(sql<number>`coalesce(sum(greatest(balance_minor, 0)), 0)::int8`.as('owedMinor'))
        .where('studentId', '=', child.id).executeTakeFirstOrThrow()
      const published = await publishedTerms(tx)
      const latest = published[0]
        ? (await loadReportCards(tx, published[0].id, { studentIds: [child.id] }))[0]
        : undefined
      return {
        id: child.id, name: child.name,
        currentTerm: term ?? null,
        attendance,
        owedMinor: Number(owed.owedMinor),
        latestResults: latest && latest.results.length
          ? { termId: published[0].id, termName: published[0].name, academicYear: published[0].academicYear, average: latest.average, position: latest.position, classSize: latest.classSize }
          : null,
      }
    })
  })

  app.get('/parent/children/:id/attendance', {
    config: parentOnly,
    schema: { params: childParams, querystring: z.object({ termId: z.uuid().optional() }) },
  }, async (request) => {
    const child = await myChild(request.parentUserId(), request.params.id)
    return db.withSchool(child.schoolId, async (tx) => {
      const term = request.query.termId
        ? await tx.selectFrom('terms').select(['id', 'name']).where('id', '=', request.query.termId).where('deletedAt', 'is', null).executeTakeFirst()
        : await tx.selectFrom('terms').select(['id', 'name']).where('isCurrent', '=', true).where('deletedAt', 'is', null).executeTakeFirst()
      if (!term) return { term: null, counts: null, days: [] }
      const days = await tx.selectFrom('attendance').select(['date', 'status'])
        .where('studentId', '=', child.id).where('termId', '=', term.id).where('deletedAt', 'is', null)
        .orderBy('date', 'desc').execute()
      return { term, counts: await attendanceCounts(tx, child.id, term.id), days }
    })
  })

  /** Results of the terms the school has published (never unpublished ones). */
  app.get('/parent/children/:id/results', { config: parentOnly, schema: { params: childParams } }, async (request) => {
    const child = await myChild(request.parentUserId(), request.params.id)
    return db.withSchool(child.schoolId, async (tx) => {
      const terms = await publishedTerms(tx)
      const cards = await tx.selectFrom('studentReportCards').select('termId')
        .where('studentId', '=', child.id).where('deletedAt', 'is', null).execute()
      const withCard = new Set(cards.map((c) => c.termId))
      const out = []
      for (const term of terms) {
        const [card] = await loadReportCards(tx, term.id, { studentIds: [child.id] })
        if (!card || card.results.length === 0) continue
        out.push({
          termId: term.id, termName: term.name, academicYear: term.academicYear, publishedAt: term.resultsPublishedAt,
          average: card.average, position: card.position, classSize: card.classSize, className: card.student.className,
          results: card.results.map((r) => ({ subject: r.subject, ca: r.ca, exam: r.exam, total: r.total, grade: r.grade, remark: r.remark })),
          hasReportCard: withCard.has(term.id),
        })
      }
      return out
    })
  })

  app.get('/parent/children/:id/report-cards/:termId', {
    config: parentOnly,
    schema: { params: z.object({ id: z.uuid(), termId: z.uuid() }) },
  }, async (request, reply) => {
    const child = await myChild(request.parentUserId(), request.params.id)
    const card = await db.withSchool(child.schoolId, (tx) => tx.selectFrom('studentReportCards as r')
      .innerJoin('terms as t', 't.id', 'r.termId')
      .select(['r.fileKey', 't.name as termName'])
      .where('r.studentId', '=', child.id).where('r.termId', '=', request.params.termId)
      .where('r.deletedAt', 'is', null).where('t.resultsPublishedAt', 'is not', null).executeTakeFirst())
    if (!card) throw notFound('Report card')
    const bytes = await storage.get(card.fileKey)
    if (!bytes) throw notFound('Report card')
    return reply.type('application/pdf')
      .header('content-disposition', `inline; filename="Report card - ${child.name.replace(/"/g, '')} - ${card.termName}.pdf"`)
      .send(Buffer.from(bytes))
  })

  /**
   * A link to a report card that works for 5 minutes without signing in, so
   * the phone's browser or PDF viewer can open it (they can't send the token).
   */
  app.post('/parent/children/:id/report-cards/:termId/link', {
    config: parentOnly,
    schema: { params: z.object({ id: z.uuid(), termId: z.uuid() }) },
  }, async (request) => {
    const child = await myChild(request.parentUserId(), request.params.id)
    const exists = await db.withSchool(child.schoolId, (tx) => tx.selectFrom('studentReportCards as r').innerJoin('terms as t', 't.id', 'r.termId')
      .select('r.id').where('r.studentId', '=', child.id).where('r.termId', '=', request.params.termId)
      .where('r.deletedAt', 'is', null).where('t.resultsPublishedAt', 'is not', null).executeTakeFirst())
    if (!exists) throw notFound('Report card')
    const expires = Math.floor(Date.now() / 1000) + LINK_SECONDS
    const payload = `${child.id}.${request.params.termId}.${expires}`
    const base = (publicUrl ?? `${request.protocol}://${request.host}`).replace(/\/+$/, '')
    return { url: `${base}/v1/parent/report-card-file?t=${payload}.${sign(payload)}`, expiresAt: new Date(expires * 1000).toISOString() }
  })

  app.get('/parent/report-card-file', {
    config: { access: 'public', rateLimit: { max: 60, timeWindow: '1 minute' } },
    schema: { querystring: z.object({ t: z.string().max(300) }) },
  }, async (request, reply) => {
    const [studentId, termId, expires, signature] = request.query.t.split('.')
    const payload = `${studentId}.${termId}.${expires}`
    const valid = signature && signature.length === 64 && timingSafeEqual(Buffer.from(sign(payload)), Buffer.from(signature))
    if (!valid || Number(expires) * 1000 < Date.now()) throw notFound('Report card (the link has expired; open it again from the app)')
    const card = await db.withBypass((tx) => tx.selectFrom('studentReportCards as r').innerJoin('terms as t', 't.id', 'r.termId')
      .innerJoin('students as s', 's.id', 'r.studentId')
      .select(['r.fileKey', 't.name as termName', 's.name as studentName'])
      .where('r.studentId', '=', studentId).where('r.termId', '=', termId)
      .where('r.deletedAt', 'is', null).where('t.resultsPublishedAt', 'is not', null).executeTakeFirst())
    const bytes = card ? await storage.get(card.fileKey) : null
    if (!card || !bytes) throw notFound('Report card')
    return reply.type('application/pdf')
      .header('content-disposition', `inline; filename="Report card - ${card.studentName.replace(/"/g, '')} - ${card.termName}.pdf"`)
      .header('cache-control', 'private, no-store')
      .send(Buffer.from(bytes))
  })

  // ── Fees ─────────────────────────────────────────────────────────────────

  app.get('/parent/children/:id/fees', { config: parentOnly, schema: { params: childParams } }, async (request) => {
    const child = await myChild(request.parentUserId(), request.params.id)
    return db.withSchool(child.schoolId, async (tx) => {
      const invoices = await tx.selectFrom('studentInvoices as i')
        .innerJoin('terms as t', 't.id', 'i.termId')
        .innerJoin('academicYears as y', 'y.id', 't.academicYearId')
        .leftJoin('invoiceBalances as b', 'b.invoiceId', 'i.id')
        .select(['i.id', 'i.invoiceNo', 'i.issuedAt', 'i.dueOn', 't.name as termName', 'y.name as academicYear',
          sql<number>`coalesce(b.total_minor, 0)::int8`.as('totalMinor'),
          sql<number>`coalesce(b.paid_minor, 0)::int8`.as('paidMinor'),
          sql<number>`coalesce(b.balance_minor, 0)::int8`.as('balanceMinor')])
        .where('i.studentId', '=', child.id).where('i.status', '<>', 'void').where('i.deletedAt', 'is', null)
        .orderBy('i.issuedAt', 'desc').execute()
      const ids = invoices.map((i) => i.id)
      const lines = ids.length ? await tx.selectFrom('invoiceLines').select(['invoiceId', 'description', 'amountMinor'])
        .where('invoiceId', 'in', ids).where('deletedAt', 'is', null).orderBy('createdAt').execute() : []
      const payments = ids.length ? await tx.selectFrom('payments').select(['invoiceId', 'receiptNo', 'amountMinor', 'method', 'paidAt', 'paystackReference'])
        .where('invoiceId', 'in', ids).where('status', '=', 'success').where('deletedAt', 'is', null).orderBy('paidAt', 'desc').execute() : []
      const payout = await activePayoutAccount(tx, child.schoolId)
      return {
        onlinePayments: paystack !== null && !!payout?.subaccountCode && payout.isActive,
        pricing: FEE_PRICING,
        invoices: invoices.map((i) => ({
          ...i, totalMinor: Number(i.totalMinor), paidMinor: Number(i.paidMinor), balanceMinor: Number(i.balanceMinor),
          lines: lines.filter((l) => l.invoiceId === i.id).map(({ invoiceId: _i, ...l }) => ({ ...l, amountMinor: Number(l.amountMinor) })),
          payments: payments.filter((p) => p.invoiceId === i.id).map(({ invoiceId: _i, paystackReference, ...p }) => ({ ...p, amountMinor: Number(p.amountMinor), online: !!paystackReference })),
        })),
      }
    })
  })

  app.post('/parent/invoices/:id/checkout', {
    config: parentOnly,
    schema: {
      params: idParams,
      body: z.object({ amountMinor: z.number().int().min(100).max(100_000_000_00).optional(), email: z.email().optional() }),
    },
  }, async (request) => {
    if (!paystack) throw new AppError('unavailable', 'Online payment is not available yet. You can pay at the school.')
    const userId = request.parentUserId()
    const invoice = await db.withBypass((tx) => tx.selectFrom('studentInvoices').select(['studentId', 'schoolId'])
      .where('id', '=', request.params.id).where('deletedAt', 'is', null).executeTakeFirst())
    if (!invoice) throw notFound('Invoice')
    const child = await myChild(userId, invoice.studentId)
    const checkout = await db.withSchool(child.schoolId, (tx) => startFeeCheckout(tx, {
      schoolId: child.schoolId, invoiceId: request.params.id, amountMinor: request.body.amountMinor, email: request.body.email, startedBy: userId,
    }))
    try {
      const base = (publicUrl ?? `${request.protocol}://${request.host}`).replace(/\/+$/, '')
      const { authorizationUrl } = await paystack.initialize(feeCheckoutInput(checkout, child.schoolId, `${base}/v1/fees/return?to=app`))
      return { reference: checkout.reference, authorizationUrl, amountMinor: checkout.amountMinor, feeMinor: checkout.feeMinor, chargedMinor: checkout.chargedMinor }
    } catch (err) {
      request.log.error({ err }, 'Paystack fee checkout (parent) could not be started')
      await db.withSchool(child.schoolId, (tx) => tx.updateTable('feeCheckouts').set({ status: 'failed' }).where('reference', '=', checkout.reference).execute())
      throw new AppError('unavailable', 'Paystack could not start the payment. Please try again in a few minutes.')
    }
  })

  app.post('/parent/checkouts/:reference/check', {
    config: parentOnly,
    schema: { params: z.object({ reference: z.string().trim().min(5).max(100) }) },
  }, async (request) => {
    const userId = request.parentUserId()
    const ref = request.params.reference
    const known = await db.withBypass((tx) => tx.selectFrom('feeCheckouts').select(['studentId', 'status']).where('reference', '=', ref).executeTakeFirst())
    if (!known) throw notFound('Payment')
    const child = await myChild(userId, known.studentId)
    const txn = known.status === 'success' || !paystack ? null : await paystack.verify(ref).catch(() => {
      throw new AppError('unavailable', 'Could not reach Paystack to check the payment. Try again shortly.')
    })
    const outcome = await db.withSchool(child.schoolId, (tx) => settleFeeCheckout(tx, ref, txn))
    if (outcome?.fresh && outcome.paymentId) void notifyPaymentReceived(db, push, outcome.paymentId)
    return { status: outcome?.status ?? known.status, receiptNo: outcome?.receiptNo ?? null }
  })

  // ── Notices from the schools ─────────────────────────────────────────────

  app.get('/parent/notices', { config: parentOnly }, async (request) =>
    db.withBypass((tx) => tx.selectFrom('notices as n')
      .innerJoin('schools as sc', 'sc.id', 'n.schoolId')
      .leftJoin('classes as c', 'c.id', 'n.classId')
      .select(['n.id', 'n.kind', 'n.title', 'n.body', 'n.createdAt', 'sc.name as schoolName', 'c.name as className'])
      .where('n.deletedAt', 'is', null)
      // Notices to a whole school the parent has a child in, or to a child's class.
      .where((eb) => eb.or([
        eb.and([eb('n.classId', 'is', null), eb('n.schoolId', 'in', childrenQuery(tx, request.parentUserId()).select('s.schoolId'))]),
        eb('n.classId', 'in', childrenQuery(tx, request.parentUserId()).select('s.classId')),
      ]))
      .orderBy('n.createdAt', 'desc').limit(50).execute()))

  // ── Push notifications ───────────────────────────────────────────────────

  app.put('/parent/push-token', {
    config: parentOnly,
    schema: { body: z.object({ token: z.string().trim().regex(/^Expo(nent)?PushToken\[[^\]]{10,200}\]$/, 'Not an Expo push token'), platform: z.enum(['android', 'ios']) }) },
  }, async (request) => {
    const userId = request.parentUserId()
    await db.withBypass((tx) => tx.insertInto('pushTokens')
      .values({ userId, token: request.body.token, platform: request.body.platform })
      .onConflict((oc) => oc.column('token').doUpdateSet({ userId, platform: request.body.platform, lastUsedAt: new Date() }))
      .execute())
    return { saved: true }
  })

  app.delete('/parent/push-token', {
    config: parentOnly,
    schema: { body: z.object({ token: z.string().trim().min(10).max(250) }) },
  }, async (request, reply) => {
    await db.withBypass((tx) => tx.deleteFrom('pushTokens').where('token', '=', request.body.token).where('userId', '=', request.parentUserId()).execute())
    return reply.status(204).send()
  })
}

/** This parent's children (active students) in schools that are open. Select columns on the result. */
function childrenQuery(tx: Tx, userId: string) {
  return tx.selectFrom('students as s')
    .innerJoin('parents as p', 'p.id', 's.parentId')
    .innerJoin('schools as sc', 'sc.id', 's.schoolId')
    .where('p.userId', '=', userId).where('p.deletedAt', 'is', null)
    .where('s.deletedAt', 'is', null).where('s.status', '=', 'active')
    .where('sc.deletedAt', 'is', null).where('sc.status', 'not in', ['suspended', 'closed'])
}

function publishedTerms(tx: Tx) {
  return tx.selectFrom('terms as t').innerJoin('academicYears as y', 'y.id', 't.academicYearId')
    .select(['t.id', 't.name', 't.sequence', 'y.name as academicYear', 't.resultsPublishedAt'])
    .where('t.resultsPublishedAt', 'is not', null).where('t.deletedAt', 'is', null)
    .orderBy('y.name', 'desc').orderBy('t.sequence', 'desc').execute()
}

async function attendanceCounts(tx: Tx, studentId: string, termId: string) {
  return tx.selectFrom('attendance')
    .select([
      sql<number>`count(*)::int`.as('totalDays'),
      sql<number>`count(*) filter (where status = 'present')::int`.as('present'),
      sql<number>`count(*) filter (where status = 'absent')::int`.as('absent'),
      sql<number>`count(*) filter (where status = 'late')::int`.as('late'),
      sql<number>`count(*) filter (where status = 'excused')::int`.as('excused'),
    ])
    .where('studentId', '=', studentId).where('termId', '=', termId).where('deletedAt', 'is', null)
    .executeTakeFirstOrThrow()
}
