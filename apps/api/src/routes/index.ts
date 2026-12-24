import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { assessmentRoutes } from './assessment.js'
import { attendanceRoutes } from './attendance.js'
import { authRoutes, type AuthRouteOptions } from './auth.js'
import { billingRoutes } from './billing.js'
import { classRoutes } from './classes.js'
import { dashboardRoutes } from './dashboard.js'
import { feePaymentRoutes } from './fee-payments.js'
import { feeRoutes } from './fees.js'
import { noticeRoutes } from './notices.js'
import { parentAppRoutes } from './parent.js'
import { parentAuthRoutes } from './parent-auth.js'
import { parentRoutes } from './parents.js'
import { promotionRoutes } from './promotion.js'
import { reportJobRoutes } from './report-jobs.js'
import { reportRoutes } from './reports.js'
import { schoolRoutes } from './school.js'
import { staffRoutes } from './staff.js'
import { studentRoutes } from './students.js'
import { subjectRoutes } from './subjects.js'
import { syncRoutes } from './sync.js'
import { userRoutes } from './users.js'
import type { SchoolAccess } from '../lib/billing.js'
import { onlineFeePayments } from '../lib/fee-payments.js'
import type { Paystack } from '../lib/paystack.js'
import type { Push } from '../lib/push.js'
import type { Sms } from '../lib/sms.js'
import type { FileStorage } from '../lib/storage.js'

export interface RouteOptions extends AuthRouteOptions {
  schoolAccess: SchoolAccess
  paystack: Paystack | null
  storage: FileStorage
  onReportQueued: () => void
  push: Push
  sms: Sms | null
}

export const routes: FastifyPluginAsyncZod<RouteOptions> = async (app, { db, tokens, config, authRateLimit, schoolAccess, paystack, storage, onReportQueued, push, sms }) => {
  // Pass only these options on: the incoming ones also carry `prefix`, which
  // would be applied a second time (/v1/v1/…).
  const options = { db, tokens, config, authRateLimit }
  const feePayments = onlineFeePayments({ db, paystack, push, log: app.log })
  await app.register(authRoutes, options)
  await app.register(userRoutes, { db: options.db })
  await app.register(schoolRoutes)
  await app.register(classRoutes)
  await app.register(subjectRoutes)
  await app.register(parentRoutes)
  await app.register(staffRoutes, { db: options.db })
  await app.register(studentRoutes)
  await app.register(assessmentRoutes)
  await app.register(attendanceRoutes)
  await app.register(feeRoutes, { db, push })
  await app.register(feePaymentRoutes, { db, paystack, feePayments, publicUrl: config.API_PUBLIC_URL ?? null })
  await app.register(noticeRoutes, { db, push, sms })
  await app.register(parentAuthRoutes, { db, tokens, config, sms, authRateLimit })
  await app.register(parentAppRoutes, { db, feePayments, storage, publicUrl: config.API_PUBLIC_URL ?? null, linkSecret: config.JWT_ACCESS_SECRET })
  await app.register(promotionRoutes)
  await app.register(reportRoutes)
  await app.register(reportJobRoutes, { db, storage, onQueued: onReportQueued })
  await app.register(dashboardRoutes)
  await app.register(syncRoutes, { db, push })
  await app.register(billingRoutes, { db, schoolAccess, paystack, feePayments, webhookSecret: config.PAYSTACK_SECRET_KEY ?? null, publicUrl: config.API_PUBLIC_URL ?? null })
}
