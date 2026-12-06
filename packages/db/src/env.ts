import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** Repository root `.env` (shared by every app in the monorepo). */
export const ROOT_ENV_PATH = join(
  dirname(fileURLToPath(import.meta.url)),
  '..', '..', '..', '.env',
)

/**
 * Loads the root `.env` into process.env without overriding variables that are
 * already set (so Render's environment always wins in production).
 */
export function loadEnv(path = ROOT_ENV_PATH): void {
  if (!existsSync(path)) return
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim())
    if (!match) continue
    const [, key, raw] = match
    if (process.env[key] !== undefined) continue
    process.env[key] = raw.replace(/^(['"])(.*)\1$/, '$2')
  }
}
