# School Management System

Desktop school management software (Tauri + Next.js), moving to a multi-school
platform. The full plan is in [docs/PLAN-saas.md](docs/PLAN-saas.md).

## Layout

```
apps/
  desktop/        Next.js UI (static export) + src-tauri (Rust shell)
packages/
  shared/         code shared by every app: grading, permissions
docs/             plans and decisions
```

Planned in later phases: `apps/api`, `apps/worker`, `apps/mobile`, `packages/db`,
`packages/sync`, `packages/reports`.

## Requirements

- Node.js 22 or newer
- pnpm 10 (`corepack enable` picks the version from `package.json`)
- Rust (stable) for the desktop app

## Commands

Run from the repository root.

| Command | What it does |
|---|---|
| `pnpm install` | install everything |
| `pnpm dev` | Next.js dev server for the desktop UI |
| `pnpm tauri:dev` | run the desktop app |
| `pnpm tauri:build` | build the Windows installer |
| `pnpm test` | run all tests |
| `pnpm typecheck` | TypeScript checks |
| `pnpm lint` | ESLint |
| `pnpm build` | build all apps |

`pnpm build` on the desktop app follows `.env.production`, which turns on demo
mode for the Vercel demo (no static export). The Tauri build uses
`pnpm --filter @sms/desktop build:tauri`, which turns demo mode off.
