// Runs before every route:
//   1. reads the Bearer token (if any) into request.auth
//   2. enforces the route's `access` rule:
//        'public'    no sign-in needed
//        'signed-in' any signed-in school staff member (the default)
//        <Feature>   staff whose role may use that feature (see @sms/shared/permissions)
//        'parent'    a signed-in parent (parents' app); parents can use nothing else
//   3. enforces the school's subscription (see lib/billing.ts):
//        read-only   only GET requests
//        locked      only routes marked `lapsed: 'allow'` (subscription page,
//                    account security)
//        suspended   nothing
//   4. gives handlers request.withSchool(fn), which runs fn in a database
//      transaction locked to the caller's school, and request.audit(…).
import type { Database, Tx } from '@sms/db'
import { can, type Feature } from '@sms/shared/permissions'
import type { FastifyRequest } from 'fastify'
import fp from 'fastify-plugin'
import { writeAudit, type AuditEntry } from '../lib/actor.js'
import { formatDay, type SchoolAccess } from '../lib/billing.js'
import { AppError, forbidden, unauthorized } from '../lib/errors.js'
import type { AccessClaims, TokenService } from '../lib/tokens.js'

export type Access = 'public' | 'signed-in' | 'parent' | Feature

/** The signed-in staff member, once access has been checked. */
export interface StaffAuth extends AccessClaims {
  schoolId: string
}

declare module 'fastify' {
  interface FastifyContextConfig {
    access?: Access
    /** 'allow': still usable when the school's subscription has lapsed. */
    lapsed?: 'allow'
  }
  interface FastifyRequest {
    auth: AccessClaims | null
    /** The signed-in staff member. Throws if the route is public and nobody signed in. */
    staff(): StaffAuth
    /** The signed-in parent's user id (routes with access: 'parent'). */
    parentUserId(): string
    /** Runs fn in a transaction that can only see the caller's school. */
    withSchool<T>(fn: (tx: Tx) => Promise<T>): Promise<T>
    /** Adds an audit log entry for the caller, inside the given transaction. */
    audit(tx: Tx, entry: AuditEntry): Promise<void>
  }
}

export interface ContextOptions {
  db: Database
  tokens: TokenService
  schoolAccess: SchoolAccess
}

export const contextPlugin = fp<ContextOptions>(async (app, { db, tokens, schoolAccess }) => {
  app.decorateRequest('auth', null)

  app.decorateRequest('staff', function (this: FastifyRequest) {
    const auth = this.auth
    if (!auth?.schoolId) throw unauthorized()
    return auth as StaffAuth
  })

  app.decorateRequest('parentUserId', function (this: FastifyRequest) {
    const auth = this.auth
    if (!auth || auth.role !== 'parent') throw unauthorized()
    return auth.userId
  })

  app.decorateRequest('withSchool', function <T>(this: FastifyRequest, fn: (tx: Tx) => Promise<T>) {
    return db.withSchool(this.staff().schoolId, fn)
  })

  app.decorateRequest('audit', async function (this: FastifyRequest, tx: Tx, entry: AuditEntry) {
    await writeAudit(tx, this.staff(), entry)
  })

  app.addHook('onRequest', async (request) => {
    const header = request.headers.authorization
    if (header?.startsWith('Bearer ')) {
      request.auth = await tokens.verifyAccess(header.slice(7))
    }

    // No matching route: let the not-found handler answer 404.
    if (!request.routeOptions.url) return

    const access = request.routeOptions.config.access ?? 'signed-in'
    if (access === 'public') return

    if (!request.auth) throw unauthorized()
    // Parents use only parent routes; staff never use them.
    if (access === 'parent') {
      if (request.auth.role !== 'parent') throw forbidden()
      return
    }
    if (!request.auth.schoolId) throw forbidden()
    if (access !== 'signed-in' && !can(request.auth.role, access)) throw forbidden()

    const { access: state, endsAt, lockedFrom } = await schoolAccess.get(request.auth.schoolId)
    if (state === 'full') return
    if (state === 'suspended') throw forbidden('This school’s account is not active. Contact support.')
    if (request.routeOptions.config.lapsed === 'allow') return
    const details = { access: state, endsAt, lockedFrom }
    const ended = endsAt ? ` on ${formatDay(endsAt)}` : ''
    if (state === 'locked') {
      throw new AppError('subscription_inactive', `The school’s subscription ended${ended} and the account is locked. An administrator can renew it on the Subscription page. No data has been deleted.`, details)
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      throw new AppError('subscription_inactive', `The school’s subscription ended${ended}. You can still look everything up, but changes are paused until an administrator renews it on the Subscription page.`, details)
    }
  })
})
