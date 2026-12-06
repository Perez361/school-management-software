// Runs before every route:
//   1. reads the Bearer token (if any) into request.auth
//   2. enforces the route's `access` rule:
//        'public'    no sign-in needed
//        'signed-in' any signed-in school staff member (the default)
//        <Feature>   staff whose role may use that feature (see @sms/shared/permissions)
//   3. gives handlers request.withSchool(fn), which runs fn in a database
//      transaction locked to the caller's school, and request.audit(…).
import type { Database, Tx } from '@sms/db'
import { can, type Feature } from '@sms/shared/permissions'
import type { FastifyRequest } from 'fastify'
import fp from 'fastify-plugin'
import { forbidden, unauthorized } from '../lib/errors.js'
import type { AccessClaims, TokenService } from '../lib/tokens.js'

export type Access = 'public' | 'signed-in' | Feature

export interface AuditEntry {
  action: string
  entity: string
  entityId?: string | null
  data?: Record<string, unknown>
}

/** The signed-in staff member, once access has been checked. */
export interface StaffAuth extends AccessClaims {
  schoolId: string
}

declare module 'fastify' {
  interface FastifyContextConfig {
    access?: Access
  }
  interface FastifyRequest {
    auth: AccessClaims | null
    /** The signed-in staff member. Throws if the route is public and nobody signed in. */
    staff(): StaffAuth
    /** Runs fn in a transaction that can only see the caller's school. */
    withSchool<T>(fn: (tx: Tx) => Promise<T>): Promise<T>
    /** Adds an audit log entry for the caller, inside the given transaction. */
    audit(tx: Tx, entry: AuditEntry): Promise<void>
  }
}

export interface ContextOptions {
  db: Database
  tokens: TokenService
}

export const contextPlugin = fp<ContextOptions>(async (app, { db, tokens }) => {
  app.decorateRequest('auth', null)

  app.decorateRequest('staff', function (this: FastifyRequest) {
    const auth = this.auth
    if (!auth?.schoolId) throw unauthorized()
    return auth as StaffAuth
  })

  app.decorateRequest('withSchool', function <T>(this: FastifyRequest, fn: (tx: Tx) => Promise<T>) {
    return db.withSchool(this.staff().schoolId, fn)
  })

  app.decorateRequest('audit', async function (this: FastifyRequest, tx: Tx, entry: AuditEntry) {
    const auth = this.staff()
    await tx.insertInto('auditLog').values({
      schoolId: auth.schoolId,
      userId: auth.userId,
      action: entry.action,
      entity: entry.entity,
      entityId: entry.entityId ?? null,
      data: JSON.stringify(entry.data ?? {}),
    }).execute()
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
    // Only school staff use these routes; parent and platform-owner routes come later.
    if (!request.auth.schoolId) throw forbidden()
    if (access !== 'signed-in' && !can(request.auth.role, access)) throw forbidden()
  })
})
