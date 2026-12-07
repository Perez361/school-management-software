// Generates src/types.ts from the live database schema (Neon dev branch).
// Run after every migration: `pnpm db:types` from the repository root.
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadEnv } from '../src/env.js'

loadEnv()
const pkgDir = join(dirname(fileURLToPath(import.meta.url)), '..')

const bin = join(pkgDir, 'node_modules', 'kysely-codegen', 'dist', 'cli', 'bin.js')

const args = [
  bin,
  '--dialect', 'postgres',
  '--url', 'env(DATABASE_URL_UNPOOLED)',
  '--out-file', 'src/types.ts',
  // Must match the parsers in src/index.ts:
  //   bigint (int8)  -> number  (money in pesewas, change_seq; safe below 2^53)
  //   numeric        -> number  (scores like 87.50)
  //   date           -> string  ('2026-01-15', no timezone shifts)
  '--type-mapping', JSON.stringify({ int8: 'number' }),
  '--numeric-parser', 'number',
  '--date-parser', 'string',
  '--exclude-pattern', 'pgmigrations',
  // Matches the CamelCasePlugin in src/index.ts.
  '--camel-case',
  ...process.argv.slice(2),  // e.g. --verify in CI
]

// No shell: on Windows a shell would strip the quotes from the JSON argument.
const result = spawnSync(process.execPath, args, { cwd: pkgDir, stdio: 'inherit' })
process.exit(result.status ?? 1)
