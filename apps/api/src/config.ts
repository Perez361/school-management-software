import { z } from 'zod'

const optionalText = z.string().trim().optional().transform((v) => (v ? v : undefined))

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  HOST: z.string().default('0.0.0.0'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  DATABASE_URL: z.string().url(),
  JWT_ACCESS_SECRET: z.string().min(32, 'JWT_ACCESS_SECRET must be at least 32 characters'),
  JWT_REFRESH_SECRET: z.string().min(32, 'JWT_REFRESH_SECRET must be at least 32 characters'),
  /** Comma-separated extra origins allowed by CORS (the desktop app's origins are always allowed). */
  CORS_ORIGINS: z.string().default(''),
  /** Public address of the API, for links Paystack sends the payer back to. Defaults to the request's address. */
  API_PUBLIC_URL: z.url().optional().or(z.literal('').transform(() => undefined)),
  /**
   * Paystack secret key: schools pay for their plan through Paystack checkout,
   * and webhooks are signed with this key. Without it, payment is unavailable.
   * Test keys (sk_test_…) everywhere except production.
   */
  PAYSTACK_SECRET_KEY: z.string().regex(/^sk_(test|live)_[A-Za-z0-9]+$/, 'must be a Paystack secret key (sk_test_… or sk_live_…)').optional()
    .or(z.literal('').transform(() => undefined)),
  /** Cloudflare R2 for generated files (report PDFs). All four, or none: then STORAGE_DIR is used. */
  R2_ACCOUNT_ID: optionalText,
  R2_ACCESS_KEY_ID: optionalText,
  R2_SECRET_ACCESS_KEY: optionalText,
  R2_BUCKET: optionalText,
  /** Folder for generated files when R2 is not set up (development, tests). */
  STORAGE_DIR: z.string().default('.storage'),
  /** Arkesel (D16): parents' sign-in codes and emergency notices. Without a key, SMS are only logged (not in production). */
  SMS_API_KEY: optionalText,
  /** The approved Arkesel sender ID, up to 11 characters (e.g. the product name). */
  SMS_SENDER_ID: z.string().trim().max(11, 'SMS_SENDER_ID can be at most 11 characters').optional().transform((v) => (v ? v : undefined)),
  /** 'true': Arkesel's sandbox (free; messages are not delivered). */
  SMS_SANDBOX: z.enum(['true', 'false']).default('false'),
  /** Optional Expo access token, if push security is turned on in the Expo account. */
  EXPO_ACCESS_TOKEN: optionalText,
  /** Run the background report worker in this process ('false' when a separate worker runs it). */
  RUN_REPORT_WORKER: z.enum(['true', 'false']).default('true'),
})

export type Config = z.infer<typeof schema> & {
  accessTokenTtlSeconds: number
  refreshTokenTtlDays: number
  corsOrigins: string[]
}

/** Reads and checks the environment. Throws with every problem listed. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = schema.safeParse(env)
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n')
    throw new Error(`Invalid environment configuration:\n${problems}`)
  }
  const c = parsed.data
  if (c.PAYSTACK_SECRET_KEY?.startsWith('sk_live_') && c.NODE_ENV !== 'production') {
    throw new Error('Invalid environment configuration: use a Paystack test key (sk_test_…) outside production')
  }
  const r2 = { R2_ACCOUNT_ID: c.R2_ACCOUNT_ID, R2_ACCESS_KEY_ID: c.R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY: c.R2_SECRET_ACCESS_KEY, R2_BUCKET: c.R2_BUCKET }
  const missing = Object.entries(r2).filter(([, v]) => !v).map(([k]) => k)
  if (missing.length > 0 && missing.length < 4) {
    throw new Error(`Invalid environment configuration: R2 file storage needs all four R2 settings; missing ${missing.join(', ')}`)
  }
  if (c.SMS_API_KEY && !c.SMS_SENDER_ID) {
    throw new Error('Invalid environment configuration: SMS_SENDER_ID is needed with SMS_API_KEY (the sender name Arkesel approved)')
  }
  if (c.JWT_ACCESS_SECRET === c.JWT_REFRESH_SECRET) {
    throw new Error('Invalid environment configuration: JWT_ACCESS_SECRET and JWT_REFRESH_SECRET must differ')
  }
  return {
    ...c,
    accessTokenTtlSeconds: 15 * 60,
    refreshTokenTtlDays: 30,
    corsOrigins: [
      // Tauri 2 webview origins (Windows uses http://tauri.localhost).
      'tauri://localhost',
      'http://tauri.localhost',
      'https://tauri.localhost',
      // Next.js dev server for the desktop UI.
      ...(c.NODE_ENV === 'production' ? [] : ['http://localhost:3000']),
      ...c.CORS_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean),
    ],
  }
}
