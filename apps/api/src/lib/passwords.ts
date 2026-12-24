import { hash, verify } from '@node-rs/argon2'
import { LIMITS } from '@sms/shared/people'
import { z } from 'zod'

// Argon2id with OWASP's recommended minimum: 19 MiB memory, 2 iterations,
// 1 lane. Stored hashes carry their own parameters, so these can be raised
// later without breaking existing passwords.
const OPTIONS = { memoryCost: 19_456, timeCost: 2, parallelism: 1 } as const

/** A password someone chooses. */
export const newPasswordInput = z.string()
  .min(LIMITS.password.min, `Use at least ${LIMITS.password.min} characters`).max(LIMITS.password.max)

export function hashPassword(password: string): Promise<string> {
  return hash(password, OPTIONS)
}

export async function verifyPassword(storedHash: string, password: string): Promise<boolean> {
  try {
    return await verify(storedHash, password)
  } catch {
    return false
  }
}

// A real hash of a random value, used when no user matches, so a failed
// sign-in takes the same time whether or not the account exists.
let dummyHash: Promise<string> | undefined
export async function burnPasswordCheck(password: string): Promise<void> {
  dummyHash ??= hash(crypto.randomUUID(), OPTIONS)
  await verifyPassword(await dummyHash, password)
}
