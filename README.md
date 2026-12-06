# School Management System

Desktop school management software (Tauri + Next.js), moving to a multi-school
platform. The full plan is in [docs/PLAN-saas.md](docs/PLAN-saas.md).

## Layout

```
apps/
  desktop/        Next.js UI (static export) + src-tauri (Rust shell)
  api/            Node + Fastify API (hosted on Render), used by the apps
packages/
  shared/         code shared by every app: grading, permissions, subjects
  db/             Postgres (Neon) migrations, typed client, seed, isolation tests
docs/             plans and decisions
```

Planned in later phases: `apps/worker`, `apps/mobile`, `packages/sync`,
`packages/reports`.

## Requirements

- Node.js 22 or newer
- pnpm 10 (`corepack enable` picks the version from `package.json`)
- Rust (stable) for the desktop app

## Commands

Run from the repository root.

| Command | What it does |
|---|---|
| `pnpm install` | install everything |
| `pnpm dev` | API (http://localhost:4000) and desktop UI (http://localhost:3000) together |
| `pnpm tauri:dev` | run the desktop app |
| `pnpm api:dev` | run the API locally on http://localhost:4000 (restarts on changes) |

To work on the desktop UI, run `pnpm dev` and open http://localhost:3000 (sign up
a school, or sign in to one). The UI talks only to the API; there is no local
database any more.
| `pnpm tauri:build` | build the Windows installer |
| `pnpm test` | run all tests |
| `pnpm typecheck` | TypeScript checks |
| `pnpm lint` | ESLint |
| `pnpm build` | build all apps |

The desktop UI calls the API at `NEXT_PUBLIC_API_URL`: `http://localhost:4000`
during `pnpm dev`, and the Render address from `apps/desktop/.env.production`
for builds (`pnpm build`, `pnpm tauri:build`).

## Database

Copy `.env.example` to `.env` and fill in the Neon **dev** branch connection
strings (see the comments in that file).

| Command | What it does |
|---|---|
| `pnpm migrate up` | apply pending migrations |
| `pnpm migrate down` | undo the last migration |
| `pnpm migrate create <name>` | new SQL migration in `packages/db/migrations` |
| `pnpm db:types` | regenerate TypeScript types from the database (run after every migration) |
| `pnpm db:seed` | add two demo schools (`--reset` replaces them) |
| `pnpm db:inspect` | list tables, security state, migrations and schools |
| `pnpm db:ping` | check both connection strings work |

Every school-owned table has row-level security. The app reaches the database
only through `db.withSchool(schoolId, …)` or `db.withBypass(…)` from
`@sms/db`, which run each transaction as the restricted `sms_app` role. Neon's
owner role bypasses row-level security, so never query as it directly.

## API

`apps/api`: Fastify on Node, deployed to Render (see `render.yaml`). Every
endpoint is listed in [docs/api.md](docs/api.md).

- Sign in: `POST /v1/auth/login` with an email (admins) or school code + staff
  ID (other staff). Send the returned access token as `Authorization: Bearer …`;
  swap the refresh token at `POST /v1/auth/refresh` when the access token
  expires (15 minutes).
- Requests run inside `db.withSchool(…)`, so a school only ever sees its own
  rows, and each route checks the caller's role against
  `@sms/shared/permissions`.
- Errors are always `{ "error": { "code", "message", "details"? } }`.
- Tests (`pnpm --filter @sms/api test`) run against the Neon **dev** branch
  with throwaway schools that are purged afterwards. Without a database (CI),
  only the database-free tests run.

### Deploying to Render

1. Create the environment group `sms-production` with the production values
   from `.env.example` (Neon **main** branch, new JWT secrets).
2. Render → New → Blueprint → this repository, or create the Web Service by
   hand with the same settings as `render.yaml`: Frankfurt, free plan, health
   check `/health`, and `pnpm migrate up` run before the API starts. Move to a
   paid plan before Paystack goes live (free instances sleep).
3. After the first deploy, set `API_PUBLIC_URL` in the group to the service's
   address.

Pushes to `master` that touch the API or shared packages deploy automatically.
