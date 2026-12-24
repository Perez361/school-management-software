import { createHmac, randomBytes } from 'node:crypto'
import { jwtVerify, SignJWT } from 'jose'

/** What a valid access token says about the caller. */
export interface AccessClaims {
  userId: string
  schoolId: string | null
  role: string
}

const ISSUER = 'sms-api'
const AUDIENCE = 'sms-app'

export class TokenService {
  private readonly accessKey: Uint8Array

  constructor(accessSecret: string, readonly accessTtlSeconds: number) {
    this.accessKey = new TextEncoder().encode(accessSecret)
  }

  /** Short-lived signed token sent as `Authorization: Bearer …` on every request. */
  async signAccess(claims: AccessClaims): Promise<string> {
    return new SignJWT({ sch: claims.schoolId, role: claims.role })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(claims.userId)
      .setIssuer(ISSUER)
      .setAudience(AUDIENCE)
      .setIssuedAt()
      .setExpirationTime(`${this.accessTtlSeconds}s`)
      .sign(this.accessKey)
  }

  /** Returns the claims, or null if the token is missing, forged or expired. */
  async verifyAccess(token: string): Promise<AccessClaims | null> {
    try {
      const { payload } = await jwtVerify(token, this.accessKey, {
        issuer: ISSUER,
        audience: AUDIENCE,
        algorithms: ['HS256'],
      })
      if (typeof payload.sub !== 'string' || typeof payload.role !== 'string') return null
      const sch = payload.sch
      return {
        userId: payload.sub,
        role: payload.role,
        schoolId: typeof sch === 'string' ? sch : null,
      }
    } catch {
      return null
    }
  }
}

/**
 * Refresh tokens are random, opaque values (not JWTs). Only an HMAC-SHA256 of
 * each is stored (keyed with JWT_REFRESH_SECRET), so a database leak does not
 * leak usable tokens.
 */
export function newRefreshToken(): string {
  return randomBytes(32).toString('base64url')
}

/**
 * The token that follows `token` in the renewal with this key: always the same
 * one, and nobody can work it out without the secret.
 */
export function nextRefreshToken(token: string, attempt: string, refreshSecret: string): string {
  return createHmac('sha256', refreshSecret).update(`next:${token}:${attempt}`).digest('base64url')
}

export function hashRefreshToken(token: string, refreshSecret: string): string {
  return createHmac('sha256', refreshSecret).update(token).digest('hex')
}
