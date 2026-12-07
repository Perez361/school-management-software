import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { assessmentRoutes } from './assessment.js'
import { attendanceRoutes } from './attendance.js'
import { authRoutes, type AuthRouteOptions } from './auth.js'
import { classRoutes } from './classes.js'
import { dashboardRoutes } from './dashboard.js'
import { feeRoutes } from './fees.js'
import { parentRoutes } from './parents.js'
import { promotionRoutes } from './promotion.js'
import { reportRoutes } from './reports.js'
import { schoolRoutes } from './school.js'
import { staffRoutes } from './staff.js'
import { studentRoutes } from './students.js'
import { subjectRoutes } from './subjects.js'
import { syncRoutes } from './sync.js'
import { userRoutes } from './users.js'

export const routes: FastifyPluginAsyncZod<AuthRouteOptions> = async (app, { db, tokens, config, authRateLimit }) => {
  // Pass only these options on: the incoming ones also carry `prefix`, which
  // would be applied a second time (/v1/v1/…).
  const options = { db, tokens, config, authRateLimit }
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
  await app.register(feeRoutes)
  await app.register(promotionRoutes)
  await app.register(reportRoutes)
  await app.register(dashboardRoutes)
  await app.register(syncRoutes, { db })
}
