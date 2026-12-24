# Plan: From single-school desktop app to multi-school platform

Status: draft for review. Nothing in this plan has been started.
Date: 2026-12-06

How to read this: the work is split into phases, in the order they should happen. Each phase
lists the **technical changes**, what you get at the end (**done when**), and the **decisions you
need to make** before or during that phase. A decision marked ⛔ blocks the phase from starting.
Every decision has a recommendation you can simply accept.

---

## The target, in one picture

```
 ┌──────────────────────┐        ┌──────────────────────┐
 │ Desktop app (Tauri)  │        │ Parents mobile app   │
 │ admin/teacher/acct   │        │ (Expo / React Native)│
 │ local SQLite cache   │        │ view + pay fees      │
 └──────────┬───────────┘        └──────────┬───────────┘
            │ HTTPS (sync + API)            │ HTTPS
            ▼                               ▼
 ┌──────────────────────────────────────────────────────┐
 │ API server: Node + TypeScript + Fastify               │
 │ login · schools · seats · sync · fees · webhooks      │
 └──────┬───────────────────┬───────────────────┬───────┘
        ▼                   ▼                   ▼
 ┌─────────────┐   ┌────────────────┐   ┌───────────────┐
 │ Neon        │◄──│ Worker         │   │ Paystack      │
 │ Postgres    │   │ (bulk reports) │   │ subscriptions │
 └─────────────┘   └───────┬────────┘   │ + subaccounts │
                           ▼            └───────────────┘
                   ┌────────────────┐
                   │ File storage   │
                   │ (PDFs, logos)  │
                   └────────────────┘
```

Already decided: Tauri desktop app, Node + TypeScript + Fastify backend, Neon Postgres,
migrations with `pnpm migrate up`, Paystack, Expo mobile app for parents, pnpm workspaces,
online-first with offline support, bulk reports in the background.

---

## Phase overview

| # | Phase | Type | Time (1 dev) | Your blocking decisions |
|---|---|---|---|---|
| 0 | Monorepo and tooling ✅ done | Technical | 1 wk | none |
| 1 | Online database ✅ done | Technical | 1–2 wk | ✅ D1, D2 decided |
| 2 | API server ✅ done, live on Render | Technical | 3–4 wk | ✅ D3, D4 decided |
| 3 | Desktop app goes online ✅ done | Technical | 2–3 wk | D5 (before Phase 9) |
| 4 | Offline mode ✅ done | Technical | 2–3 wk | D6, D7 (recommendations used) |
| 5 | Subscriptions and seats ✅ built | Business + technical | 1–2 wk | D10 prices still open |
| 6 | School fee collection ✅ built (test-mode payment pending a Paystack test key) | Business + technical | 2–3 wk | ✅ D12, D13, D14 decided |
| 7 | Bulk reports ✅ built (R2 keys still to add) | Technical | 1–2 wk | ✅ D15 decided |
| 8 | Parents mobile app ✅ built (needs Arkesel key, Expo account) | Product | 3–4 wk | ✅ D16, D17 decided |
| 9 | Release and first school live 🔨 tooling built; waiting on D5, D18–D20 | Launch | 2 wk | D18, D19, D20 |
| 10 | Owner console | Business tooling | 1–2 wk | D21 |

Total: about 5–7 months for one developer. Phases 7, 8 and 10 can run in parallel with help.

---

## Phase 0 — Monorepo and tooling

**Goal:** same app, new structure. Nothing changes for users.

**Technical changes**
- Switch npm → pnpm (`pnpm import` converts `package-lock.json`, then delete it).
- Create the workspace layout:
  ```
  apps/desktop     current Next.js UI + src-tauri (moved here)
  apps/api         (empty for now)
  apps/worker      (empty for now)
  apps/mobile      (empty for now)
  packages/shared  types, zod schemas, grading (lib/grades.ts), permissions (lib/permissions.ts)
  packages/db      migrations, database client, generated types
  packages/sync    offline sync protocol (shared by desktop and API)
  packages/reports report templates
  ```
- Add Turborepo with root scripts: `pnpm dev`, `pnpm build`, `pnpm test`, `pnpm lint`.
- Update `tauri.conf.json` (`beforeDevCommand`/`beforeBuildCommand` use pnpm, new paths).
- Turn off `typescript.ignoreBuildErrors` in `next.config.ts` and fix the type errors it was hiding.
- CI on GitHub Actions: lint, test, build on every push.

**Done when:** the current app builds, runs and passes its tests from the new layout.

**Your decisions:** none.

---

## Phase 1 — Online database

**Goal:** the full multi-school database exists on Neon and can be built from zero with one command.

**Technical changes**
- Neon project with branches: `main` (production), `staging`, `dev`.
- `packages/db` with **node-pg-migrate**. From the repo root:
  - `pnpm migrate create <name>` — new migration file
  - `pnpm migrate up` — apply pending migrations
  - `pnpm migrate down` — undo the last one
  Migrations use Neon's **direct** connection string (`DATABASE_URL_UNPOOLED`); the app uses the pooled one.
- **Kysely** query builder, with TypeScript types generated from the database (`pnpm db:types`).
- Schema rules for every table:
  - `id uuid` (not 1, 2, 3 — offline PCs must create records without clashing)
  - `school_id uuid` on every school table
  - `created_at`, `updated_at`, `deleted_at` (soft delete so deletions sync)
  - `version` and `change_seq` (used by sync to detect conflicts and find changes)
  - money as whole pesewas (`amount_minor bigint`), never decimals
- Tables ported from today: classes, parents, staff, students, subjects, class_subjects, results,
  ca_score_entries, attendance, users. (`CAScore` is not a table any more: the CA total is
  calculated from `ca_score_entries`, as the old app already did. School settings moved onto
  `schools`; current term/year onto `academic_years` and `terms`.) Since 2026-12-23 results follow
  the CA scores whenever one changes: the rules are in `packages/shared/src/gradebook.ts`.
  What pupils owe is worked out in `packages/shared/src/fees.ts` (docs/adr/0003).
- New tables now: schools, academic_years, terms, plans, subscriptions, devices, refresh_tokens,
  fee_items, student_invoices, invoice_lines, payments, audit_log, plus the `invoice_balances` view.
- New tables added later, by a migration in the phase that uses them (so they are designed with
  the code): sync_operations (Phase 4), school_payout_accounts and paystack_events (Phases 5–6),
  report_jobs (Phase 7), notifications (Phase 8).
- Row-Level Security on every school table, so a query can never return another school's rows
  even if the code forgets to filter.
  **Found while building:** Neon's owner role (`neondb_owner`) bypasses row-level security. So
  every transaction runs as a restricted role, `sms_app`, and `@sms/db` only offers
  `db.withSchool(…)` and `db.withBypass(…)`. There is no way to query outside them.
- References between school tables use `(school_id, id)` pairs, so even code with security
  bypassed can't link one school's student to another school's class.
- Seed script that creates two demo schools; automated isolation tests against the dev branch.

**Status (2026-12-06): done on the `dev` branch.** 5 migrations applied, types generated, seed
and 10 isolation tests pass. Production (`main`) gets the same migrations when the API is first
deployed in Phase 2.

**Done when:** `pnpm migrate up` on an empty Neon branch builds the whole schema; types generate;
seed runs.

**Your decisions**
- ✅ **D1. Keep or drop Supabase?** **Decided 2026-12-06: drop Supabase.**
  Options: (a) drop it, Neon + your own API replace it; (b) keep Supabase instead of Neon.
  *Recommendation:* (a) drop it. You chose Neon; running both adds cost and confusion.
  The `supabase/` folder was deleted in Phase 0. The Supabase sync in `sync.rs` and the
  Supabase fields on the settings and setup screens are removed in Phase 3.
- ✅ **D2. Neon region.** **Decided 2026-12-06: Frankfurt (`aws-eu-central-1`).**
  Neon has no Africa region; the nearest are in Europe (about 100–150 ms from Ghana, fine for this app).
  *Recommendation:* Frankfurt (`aws-eu-central-1`). The API server must be hosted in the same region.

---

## Phase 2 — API server

**Goal:** every screen in the desktop app has a matching, secure API endpoint, for many schools.

**Technical changes**
- `apps/api` with **Fastify**, request/response validation with zod schemas from `packages/shared`.
- Login: access token (15 min) + refresh token (30 days, rotated). Since 2026-12-23 a lost answer to
  a renewal no longer signs anyone out: the apps ask again (`packages/shared/src/renewal.ts`,
  `apps/api/src/lib/refresh-tokens.ts`).
- Tenancy plugin: each request is locked to the logged-in user's school, at the code level and with
  Row-Level Security in the database.
- Roles: `platform_owner` (you), `school_admin`, `teacher`, `accountant`, `parent`.
  `lib/permissions.ts` moves to `packages/shared` and is enforced by the API.
- Endpoints for all current features: students, parents, staff, classes, subjects, CA scores,
  results, exam records, attendance, promotion, settings, users, dashboard figures.
- Audit log for grades, money and user changes.
- Rate limiting on login; structured logs; error tracking (e.g. Sentry).
- Tests: every endpoint run as school A must never see or change school B's data.
- Hosting: Render, Frankfurt region (same region as Neon). API as a web service, worker as a background worker.

**Done when:** two test schools can be fully operated through the API, and the isolation tests pass.

**Status (2026-12-06): built and tested locally; not yet deployed.** `apps/api` covers every
desktop feature (endpoint list in [docs/api.md](api.md)). 36 API tests pass against the Neon
`dev` branch, including cross-school isolation and role permissions. Deployment settings are in
`render.yaml`.
- **Added to the database:** per-school counters for student, staff, receipt and invoice numbers,
  and an owner-only `app.purge_school` for removing a school completely.
- **Notifications fixed:** the old desktop notifications queried column names that don't exist, so
  they never worked; the API computes them correctly.
- **Payments:** schools now record payments against invoices, and anything above the balance owed
  is refused. Phase 3 needs to adjust the desktop billing screens to match.
- **Not done in this phase:** Sentry error tracking (needs no decision; add it when deploying), and device
  activation (Phase 3).

**Your decisions**
- ✅ **D3. Hosting provider for the API and worker.** **Decided 2026-12-06: Render, Frankfurt region.**
  Options: Railway (simplest), Render (simple, predictable pricing), Fly.io (more control).
  *Recommendation:* Railway or Render to start; both deploy from GitHub with no server management.
- ✅ **D4. How staff sign in.** **Decided 2026-12-06: both. Admins use email + password; teachers and other staff use school code + staff ID + password (e.g. `ACS` + `T001`).**
  Options: (a) email + password; (b) staff ID + password; (c) both.
  *Recommendation:* (c). Admins use email; teachers often only have a staff ID.
  Note: login now needs a school code or email domain to know which school the staff ID belongs to,
  e.g. school code `ACS` + staff ID `T001`.

---

## Phase 3 — Desktop app goes online

**Goal:** the desktop app works against the online server instead of its own Rust backend.

**Technical changes**
- Desktop app signs in to the API; tokens stored in the Windows credential store (OS keychain).
- **Device activation:** first launch on a PC asks a school admin to sign in, which registers the PC
  to that school.
- Local SQLite becomes a **cache** of the school's data, filled by downloading changes from the
  server (`/sync/pull`). Screens read from the cache, so they stay fast.
- Writes go to the server (online only in this phase; offline comes in Phase 4).
- School name and logo come from the server, not from the app build. Product renamed to a generic
  name; `identifier` in `tauri.conf.json` changed to the platform's.
- Rust trimmed down to: window, local SQLite, secure token storage, auto-updater, printing.
- Removed: the WiFi/LAN server (`http_server.rs`), JWT/bcrypt in Rust, most of `commands.rs`,
  Supabase sync in `sync.rs`.

**Done when:** the full app works online against the API for a test school, on two PCs at once,
each seeing the other's changes.

**Status (2026-12-06): done, online-only.**
- Every screen now calls the API: sign-in (admin email / school code + staff ID), school
  sign-up, students, parents, staff, user accounts, classes, subjects, CA, exam records,
  results, attendance, billing, promotion, reports, dashboard, notifications, settings.
- Rust is a thin shell: window + three commands that keep the refresh token in Windows
  Credential Manager. The Axum server, local database code and Supabase sync are deleted. The old
  `school.db` file stays on each PC for the Phase 9 import.
- Each computer registers itself at sign-in; admins see and remove computers under
  Settings → Computers (removing one signs it out).
- Terms are picked from the real academic calendar (Settings → Academic Calendar) instead of
  typed "Term 1" + "2024".
- Billing works with fee items → invoices → payments: bill a whole class from the term's fee
  items, record payments against invoices (receipt numbers), reverse mistakes, void unpaid
  invoices. The old quick "fee type + amount + paid" entry still works from Record Payment.
- School name and logo come from the server; the welcome screen is no longer school-specific.
- The fake-data web demo (and its Vercel build) was removed, as decided.
- **Moved to Phase 4:** the local SQLite copy of the school's data and `/sync/pull`. They only
  matter for working offline, so they are built together with the outbox.
- Checked in the browser against a local API: sign-up, adding a class and a student, billing a
  class, recording and reversing a payment, entering an exam score and seeing the ranking.
- Running the API on a PC in Ghana against Neon in Frankfurt makes each request take
  seconds; on Render (same region as Neon) round trips are ~1 ms.

**Your decisions**
- **D5. Product name and app identifier.** No longer blocks this phase: the app now shows each
  school's own name, and installed copies only depend on the identifier once auto-updates exist
  (Phase 9). Decide before the first installer goes to schools.
  The app is currently named "Ambassadors Christian School" with identifier `com.acs.sms` in
  `tauri.conf.json`. It needs a platform brand (e.g. "<YourBrand> School Manager",
  `com.<yourbrand>.app`).

---

## Phase 4 — Offline mode

**Goal:** when the internet drops, people keep working; when it returns, everything catches up.

**Technical changes**
- (Moved from Phase 3) Local SQLite on each PC holds a copy of the school's data, filled by
  downloading changes from the server (`/sync/pull`, using `change_seq`). Screens read from it.
- Every change made in the app is saved locally and added to an **outbox** (a queue of actions like
  "attendance marked", "score entered", "cash payment recorded").
- When online, the outbox is sent to `/sync/push`. The server runs each action through the same
  checks as normal API calls, and ignores any action it has already applied (safe to resend).
- Conflict rules, per kind of data:

  | Data | When two people changed it |
  |---|---|
  | Attendance | the register taken later wins, pupil by pupil |
  | Scores (CA, exams) | flagged for the admin to choose |
  | Student / parent / staff details | different fields merge; same field → flagged |
  | Cash payments | always kept, never overwritten; possible duplicates flagged (same pupil, amount and day): asked about at the form, listed on the Billing page if it was offline |
  | Deletes vs. edits | flagged |

- A **Conflicts** screen for the school admin to resolve flagged items.
- Status in the app: Online · Offline (N changes waiting) · Syncing · Needs review.
- Warning when changes have been waiting too long (risk of loss if the PC dies).
- Subscription check offline: the app works up to the grace period since the last successful check.
- Server accepts the previous app version's actions for at least one release, so PCs that were
  offline during an update don't lose work.

**Done when:** pull the network cable on two PCs, work on both, reconnect, and everything syncs
correctly, with conflicts showing on the Conflicts screen. Automated sync tests pass.

**Status (2026-12-07): done.**
- **API:** `POST /v1/sync/push` takes a batch of offline changes (attendance, CA, exam scores,
  students, parents, payments). Each has a desktop-made id; outcomes are stored in
  `sync_operations`, so a resent change is answered, not applied twice. Since 2026-12-23 every such
  save goes this way, online too, so each rule exists once ([why](adr/0001-every-save-goes-to-this-computer-first.md)).
- **Conflicts:** an exam score someone else changed meanwhile, or a student/parent field edited on
  both sides, is not overwritten: whoever made the change chooses "Use mine" or "Keep theirs", at the
  form or later under "Needs review". Different fields of the same record merge. Attendance: the
  register taken later wins, pupil by pupil.
  Offline cash is recorded as provisional and gets its real receipt number on sync; anything above
  the balance is refused and shown for review.
- **Desktop:** every screen's data is kept on the computer (IndexedDB) and shown when the server
  can't be reached. Student, parent and attendance lists work offline even for combinations not
  opened before, built from the school lists refreshed every 5 minutes. Offline changes queue
  and show on screen at once, and are sent automatically when the connection returns (checked
  every 15 seconds). The app opens offline as the last signed-in user.
- **Status badge** in the sidebar (Online / Offline · N waiting / Syncing / needs review) opens
  the Connection & Changes screen. After 7 days without reaching the server, changes pause.
- **Changed from the plan:** IndexedDB in the app window instead of a separate SQLite file. The
  desktop only needs a cache and a queue, and IndexedDB needs no extra Rust or schema to maintain.
  Full row-by-row replication (`/sync/pull`) was not needed for the agreed offline list.
- **Not offline (as decided):** new charges/invoices, online payments, staff logins, settings,
  promotion, bulk reports. (CA scores still waiting count in the totals on the exam and results
  screens since 2026-12-23.)
- Tested: 6 API sync tests, 9 desktop offline tests, and in the browser: server stopped →
  attendance taken → "Offline · 1 waiting" → server back → synced by itself, data correct.

**Your decisions**
- ✅ **D6. What works offline?** **2026-12-07: going ahead with the recommended list below (the user asked to continue; easy to change).** Proposed:
  - ✅ offline: view all school data, mark attendance, enter CA and exam scores, add/edit students
    and parents, record **cash** payments (receipt marked "provisional" until synced), print a single
    report card or receipt
  - ❌ online only: Paystack payments, creating staff logins, settings, year-end promotion, bulk
    reports, publishing results to parents
  *Recommendation:* accept this list. Each extra offline feature adds conflict cases to handle.
- ✅ **D7. Grace period offline.** **2026-12-07: 7 days (recommendation).** How long can a PC work without reaching the server before the app
  goes read-only? *Recommendation:* 7 days.

---

## Phase 5 — Subscriptions and seats (schools pay you)

**Goal:** schools sign up, pay you through Paystack, and are limited by their plan.

**Technical changes**
- `plans` and `subscriptions` tables connected to Paystack Plans and Subscriptions.
- **Subscribe / upgrade** in the desktop app opens Paystack's checkout page.
- Paystack webhooks update the school's status: `charge.success`, `subscription.create`,
  `invoice.payment_failed`, `subscription.not_renew`, `subscription.disable`.
  Every webhook's signature is checked (`x-paystack-signature`, HMAC-SHA512), and each event is
  processed only once.
- **Seat limit:** creating or re-activating a staff login is refused when the school is at its limit.
- **Device limit:** activating a new PC is refused when the school is at its limit; admins can
  remove old PCs.
- Trial plan for new schools; read-only mode after a lapse; lock-out after the grace period.
- Paystack test keys on dev/staging, live keys only on production.

**Done when:** a test school can start a trial, subscribe, hit its seat limit, upgrade, miss a
payment, become read-only, pay, and be restored, all in Paystack test mode.

**Status (2026-12-07): built; waiting for prices (D10) and Paystack test keys.**
- **Pay per period, not auto-renewing subscriptions.** Paystack's recurring subscriptions only
  charge cards; mobile money can't be charged on a schedule (Paystack Ghana docs). So each
  payment is a one-off Paystack checkout (mobile money, card or bank) for one period of a plan,
  and it extends the school's paid-until date. The app reminds schools 7 days before the end.
  Auto-renew by card can be added later for schools that want it.
- **Plans** live in `apps/api/src/plans.ts` (price in GHS, period, seats, computers, students).
  The API writes them into the `plans` table when it starts, so a price change is "edit, push,
  Render redeploys"; no desktop update. A plan without a price is not offered. New period option:
  **termly (4 months)**, besides monthly / quarterly / 6 months / yearly.
- **Access** is worked out from the paid-until date: full → read-only for 14 days (look things up,
  no changes; offline changes wait on the PC) → locked (only the Subscription page and account
  security). Nothing is deleted. Suspended/closed schools (set by you) can't sign in.
- **Limits:** creating or re-enabling a staff login beyond the plan's seats, adding students beyond
  its student limit (online or synced from offline), and signing in on a new computer beyond its
  computer limit are refused with a clear message. An admin signing in on a new computer when all
  places are taken can pick an old computer to remove, so a school that replaced its PC is never
  locked out. Downgrading never removes anything; it only stops adding more.
- **Payment confirmation** comes from whichever is first: Paystack's webhook
  (`/v1/webhooks/paystack`, signature checked, each event processed once), the payer's browser
  landing on `/v1/billing/return`, or the app checking every 5 seconds while the admin pays. All
  three are idempotent, so a missed webhook (e.g. the free Render instance asleep) costs nothing.
  Paying early adds the new period after the current one; switching plans changes limits at once.
- **Desktop:** Subscription page (status, usage, plans, pay, payment history), reminder and
  read-only banners for everyone, lock screen, "replace a computer" at admin sign-in. Checkout
  opens in the system browser through a Rust command that only accepts Paystack checkout links.
- Tested: 18 API billing tests (trial → pay → seat/student/computer limits → upgrade → read-only →
  locked → webhook restores → resent webhook ignored → underpayment refused), 9 desktop tests,
  and in the browser: trial page, read-only banner with the change refused, lock screen, Subscription
  page still open while locked.
- **To go live:** fill in prices in `plans.ts`; add `PAYSTACK_SECRET_KEY` (test key) to `.env`
  and the Render env group; in Paystack → Settings → API Keys & Webhooks set the webhook URL to
  `https://sms-api-bidh.onrender.com/v1/webhooks/paystack`; set `API_PUBLIC_URL` on Render.

**Your decisions**
- ✅ **D8. How you charge schools.** **2026-12-07: set plans, paid one period at a time (see Status).**
  Options: (a) set plans (e.g. Basic / Standard / Premium with seat and student limits);
  (b) per seat per month; (c) per student per term.
  *Recommendation:* (a) set plans. Paystack subscriptions charge a fixed amount per interval, so
  per-seat pricing means changing the subscription every time seats change.
- ✅ **D9. What a seat is.** **2026-12-07: recommendation used.**
  *Recommendation:* one active staff login (admin, teacher, accountant). Parents are free and unlimited.
- ⛔ **D10. Plans, prices, limits, billing interval.** Suggested limits are in `apps/api/src/plans.ts`
  (Basic 5 staff / 2 PCs / 300 students, Standard 15 / 4 / 800, Premium 40 / 10 / unlimited, all
  termly); **prices are blank, so nothing is on sale until you fill them in.**
  For each plan: price (GHS), monthly / termly / yearly, number of seats, number of PCs, max students.
  You fill this in; the system reads it from the `plans` table, so prices can change later
  without a new app release.
- ✅ **D11. Trial and lapse rules.** **2026-12-07: recommendation used (30-day trial with 10 staff,
  3 PCs, unlimited students; 14 days read-only; trial limits are in `plans.ts`).**
  Trial length (*recommendation:* 30 days, no card), days read-only after a missed payment before
  lock-out (*recommendation:* 14 days). Data is never deleted on lock-out.

---

## Phase 6 — School fee collection (parents pay schools)

**Goal:** schools bill students and collect fees through Paystack; money goes straight to the school.

**How parents pay (decided 2026-12-07):** in the parents' app (Phase 8), which also alerts them to
amounts owed and payments made, or in person at the school. Schools do **not** send payment links.
Until the app exists, the school's accountant can start a Paystack payment (MoMo or card) for a
parent at the desk; the app reuses the same server flow.

**Technical changes**
- Fee setup per school: fee items (tuition, PTA, feeding…), per term, per class or whole school. ✅ (Phase 2)
- Student invoices per term, with balances; cash payments still recordable at the school. ✅ (Phase 2)
- **Paystack subaccount** per school: the admin enters the school's bank or mobile-money payout
  details; the API creates the subaccount with your commission.
- Payment flow: payer → Paystack checkout (card or mobile money) → webhook → server confirms
  with Paystack's **verify** call → payment recorded → receipt issued → school notified.
  A payment is never marked paid just because the app says so.
- Each payment charges the parent the invoice amount **plus Paystack's fee**; the platform's
  **1.5%** goes to the main account, the rest settles to the school.
- Daily **reconciliation** job compares Paystack's records with yours and flags differences.
- ~~Refunds through Paystack's refund API, admin only, recorded in the audit log.~~ Schools give money
  back themselves and record it, admin only (docs/adr/0005).

**Done when:** a test payer pays a test invoice in Paystack test mode; the school's balance,
receipt, and reconciliation report are all correct.

**Status (2026-12-07):** built and tested against a stand-in for Paystack (API, desktop and
database tests). The real test-mode payment waits for a Paystack **test** secret key in `.env`
and on Render. Built: payout account → subaccount (Settings), "Take online payment" on an invoice,
webhook + check + return-page confirmation, daily reconciliation, and
notifications for payments received and problems found.

**Added 2026-12-23:** a pupil's credit can be used on another of their bills, and taken off again
(administrators and accountants; docs/adr/0004). Refunds through Paystack were removed, because they
would come out of the platform's money: the school gives money back itself, all or part of a payment,
and an administrator records it (docs/adr/0005). Not built yet: using credit on a brother's or
sister's bill.

**Your decisions**
- ✅ **D12. Where school money goes:** a Paystack subaccount per school; money settles straight to
  the school, so the platform never holds school money.
- ✅ **D13. Your commission:** 1.5% of each online fee payment (not on cash paid at the school).
- ✅ **D14. Who pays Paystack's fee:** the parent, added on top at checkout.

---

## Phase 7 — Bulk reports

**Goal:** report cards and statements for whole classes or schools, generated in the background.

**Technical changes**
- `apps/worker`: a separate process that runs background jobs using **pg-boss** (job queue stored in
  Postgres; no extra service).
- Desktop requests a report → job created → worker builds the PDFs per class → uploads to file
  storage → app shows "ready" with a download link.
- Report templates move to `packages/reports` (server-side PDF generation).
- Fair sharing: each school limited to a few jobs at once, so one big school doesn't block others.
  More worker processes added as schools grow.
- When a school **publishes** term results, the worker generates every student's report card for
  the parents app.
- Single report cards can still be printed offline on the desktop with the existing jsPDF code.
- Neon note: the worker checks for jobs every 30–60 s, which keeps the database from sleeping
  (affects Neon cost).

**Done when:** a full school's term report cards are generated in the background and downloadable.

**Status (2026-12-07):** built. A whole school's report cards (226 students, demo school) build in
about 8 seconds into one 3 MB PDF. Changes from the plan: the job queue is our own
`report_jobs` table (FOR UPDATE SKIP LOCKED, at most 2 running per school) rather than pg-boss, and
the worker runs inside the API process because Render's free plan has no background workers
(`pnpm --filter @sms/api worker` runs it separately later). Templates live in `packages/reports`,
shared with the desktop. Until the R2 keys are set, files go to the server's disk (lost at each deploy
on Render). Publishing a term's results builds each student's card for the parents' app.

**Changed 2026-12-23:** parents see the marks as published, in the app and on the PDF, until the school
publishes again ([ADR 0002](adr/0002-parents-see-marks-as-published.md)).

**Your decisions**
- ✅ **D15. File storage provider** (PDFs, logos, student photos). **Decided 2026-12-06: Cloudflare R2.**
  Options: Cloudflare R2 (no download fees), AWS S3, Backblaze B2.
  *Recommendation:* Cloudflare R2.

---

## Phase 8 — Parents mobile app

**Goal:** the parents' window into the school: their children's records and performance, notices
from the school, and fee payments, from their phones.

**Technical changes**
- `apps/mobile` with Expo (Android and iOS from one codebase), sharing types and rules with the
  rest through `packages/shared`.
- Sign in with phone number + SMS code.
- Per child: school records, attendance, how they are performing (published results and report
  cards), fee invoices and balance.
- **Notices from the school:** PTA meetings, events and emergencies, sent from the desktop app;
  emergencies flagged as urgent.
- Pay fees with Paystack (card / mobile money) through the Phase 6 flow, receipt history.
- Push notifications: amounts owed, payments received, results published, notices.
- Offline: shows the last loaded data; no changes offline.

**Done when:** pilot parents can sign in, see results, pay fees, and receive notifications.

**Status (2026-12-07):** built. API: parent sign-in by SMS code, parent views (children across
schools, attendance, published results and report cards, fees and paying), notices with push and
emergency SMS, push for payments and published results. Desktop: Notices page. App: `apps/mobile`
(see docs/mobile.md). Still needed from you: an Arkesel key and sender ID, an Expo account (EAS) for
push-capable builds, store developer accounts, and the product name (D5).

**Your decisions**
- ✅ **D16. SMS provider: Arkesel** (decided 2026-12-07), for sign-in codes and emergency notices.
  Needs an Arkesel API key and an approved sender ID (up to 11 characters).
- ✅ **D17. Platforms: Android and iPhone together** (decided 2026-12-07), one Expo codebase.
  Publishing needs a Google Play developer account and an Apple developer account.
- ✅ **Notices:** only administrators send them; every notice reaches the app, and emergencies
  also go out by SMS.

---

## Phase 9 — Release and first school live

**Goal:** the existing school moves onto the platform; installers are signed and update themselves.

**Technical changes**
- ~~One-time import of the old `school.db`~~: not needed (decided 2026-12-07). Schools start fresh
  on the platform.
- Windows code signing (so Windows doesn't show "unknown publisher" warnings).
- Auto-updater (`tauri-plugin-updater`) with releases hosted on file storage or GitHub Releases.
- Staging → production promotion; backups (Neon point-in-time restore + nightly export).
- Monitoring and alerts for the API, worker and webhooks.

**Done when:** the first school runs on the platform in production for two weeks without data issues.

**Status (2026-12-07):** built: desktop auto-updater (signed releases on GitHub, off until the
updater key is set), `pnpm release:desktop` and the release workflow, `/health/ready`, nightly
exports to R2 (30 days) next to Neon point-in-time restore, and the runbook in docs/release.md.
No Sentry (decided 2026-12-07): monitoring is an uptime monitor on /health/ready plus Render logs.
Waiting on you: D5, D18, D19, D20, plan prices (D10), live keys on Render.

**Your decisions**
- ⛔ **D18. Data protection registration.**
  The platform stores children's personal data. Ghana's Data Protection Act, 2012 likely requires
  registration with the Data Protection Commission. Get legal advice before taking paying schools.
- ⛔ **D19. Code-signing certificate.**
  Needs a registered business or individual identity; costs money yearly. Without it, Windows warns
  on every install.
- **D20. Pilot school and pilot terms.** Which school(s) go first, and at what price (free pilot term?).

---

## Phase 10 — Owner console

**Goal:** you run the business without touching the database.

**Technical changes**
- Screens for `platform_owner`: schools list and status, plans and prices, subscriptions, revenue,
  commissions earned, failed payments, devices, support tools (reset a school admin's password,
  extend a trial, suspend a school).

**Your decisions**
- **D21. Where the owner console lives.**
  Options: (a) inside the desktop app, visible only to your account; (b) a small separate web page.
  *Recommendation:* (a) to start; no extra app to build or host.

---

## All decisions in one list

| # | Decision | Needed by | Recommendation |
|---|---|---|---|
| D1 | Keep or drop Supabase | Phase 1 | ✅ Decided: drop |
| D2 | Neon region | Phase 1 | ✅ Decided: Frankfurt |
| D3 | API hosting provider | Phase 2 | ✅ Decided: Render (Frankfurt) |
| D4 | Staff sign-in method | Phase 2 | ✅ Decided: email, or school code + staff ID |
| D5 | Product name + app identifier | Before Phase 9 | Your brand, decided once |
| D6 | What works offline | Phase 4 | ✅ Proposed list (recommendation) |
| D7 | Offline grace period | Phase 4 | ✅ 7 days (recommendation) |
| D8 | How you charge schools | Phase 5 | ✅ Set plans, paid per period (MoMo can't auto-renew) |
| D9 | What a seat is | Phase 5 | ✅ One active staff login |
| D10 | Plans, prices, limits | Phase 5 | ⛔ Limits suggested; you fill in prices |
| D11 | Trial and lapse rules | Phase 5 | ✅ 30-day trial, 14 days read-only |
| D12 | Where school money goes | Phase 6 | ✅ Decided: Paystack subaccount per school |
| D13 | Your commission on fees | Phase 6 | ✅ Decided: 1.5% of online fee payments |
| D14 | Who pays Paystack's fee | Phase 6 | ✅ Decided: the parent, on top |
| D15 | File storage | Phase 7 | ✅ Decided: Cloudflare R2 |
| D16 | SMS provider | Phase 8 | ✅ Decided: Arkesel |
| D17 | Mobile platforms | Phase 8 | ✅ Decided: Android and iPhone together |
| D18 | Data protection registration | Phase 9 | Get legal advice |
| D19 | Code-signing certificate | Phase 9 | Buy before launch |
| D20 | Pilot school and terms | Phase 9 | You decide |
| D21 | Owner console location | Phase 10 | Inside the desktop app |

One technical choice to confirm before Phase 0 ends: **sync logic in TypeScript** (shared with the
server, Rust kept small) rather than in Rust (every rule written twice). Recommendation: TypeScript.

---

## Biggest risks

1. **Offline sync** is the hardest part. Keep the offline list short (D6) and test it heavily.
2. **One school seeing another's data.** Row-Level Security plus isolation tests in Phase 2.
3. **Payment errors.** Webhook signature checks, confirm every payment with Paystack, daily reconciliation.
4. **Scope creep.** Finish phases in order; the parents app waits until the core is stable.
5. **School connectivity.** Offline mode, small sync payloads, automatic retries.
