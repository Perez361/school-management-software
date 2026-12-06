import { z } from 'zod'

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
