# API reference (v1)

Base address: `http://localhost:4000` locally, the Render URL in production.
All paths below start with `/v1`. Bodies and responses are JSON in camelCase.

## Conventions

- **Sign-in:** send `Authorization: Bearer <accessToken>` on every request except
  those marked *public*.
- **Access:** the role permissions in `packages/shared/src/permissions.ts`.
  *signed-in* means any staff member of the school.

  | Role | Can use |
  |---|---|
  | admin | everything, including the subscription |
  | teacher | dashboard, students (view), ca-scores, results, attendance, reports |
  | accountant | dashboard, students (view), billing, reports |
- **Money:** whole pesewas, in fields ending `Minor` (GHS 1,500.00 = `150000`).
- **Dates:** `YYYY-MM-DD`. Timestamps are ISO 8601 with a time zone.
- **Terms:** `termId` is optional wherever it appears. Leaving it out means the
  school's current term.
- **Deletes:** records are soft-deleted, so the deletion reaches other devices.
  `DELETE` returns `204`.
- **Desktop sign-in:** sign-up, sign-in and refresh accept an optional
  `device: { id, name, platform, appVersion? }`. This registers the computer; once an admin
  removes it, sign-in from it is refused.
- **Photos:** `photoUrl` is an embedded image (`data:image/…;base64`) or an `https://` address.
- **Blank emails:** an empty `email` means none.
- **Errors:** `{ "error": { "code", "message", "details"? } }`. The codes and
  their HTTP statuses are:

  | Code | Status |
  |---|---|
  | `validation`, `bad_request` | 400 |
  | `unauthorized` | 401 |
  | `forbidden` | 403 |
  | `not_found` | 404 |
  | `conflict` | 409 |
  | `subscription_inactive` | 402 |
  | `plan_limit` | 403 |
  | `rate_limited` | 429 |
  | `internal` | 500 |
  | `unavailable` | 503 |

  For validation errors, `details` lists `{ field, message }` for each problem.
- **Other schools:** asking for another school's record returns `404`, the same
  as a record that doesn't exist.
- **Lapsed subscription:** when the school's paid period (or trial) has ended, requests other
  than `GET` get `402 subscription_inactive` with `details: { access: "read_only", endsAt,
  lockedFrom }`. From `lockedFrom` (14 days later) every request does (`access: "locked"`),
  except the subscription routes, `/me`, user and computer management, and password changes.
- **Plan limits:** adding a staff login, student or computer beyond the plan returns
  `403 plan_limit` with `details: { kind: "seats" | "students" | "devices", limit, used }`.

## Sign-up and sign-in

| Method | Path | Access | Notes |
|---|---|---|---|
| POST | `/signup` | public, rate-limited | `{ school: { name, code, phone?, email?, address? }, admin: { name, email, password } }` → session. Creates the school (30-day trial), the academic year with 3 terms (current term set from today's date) and the GES subjects. |
| POST | `/auth/login` | public, rate-limited | `{ email, password, schoolCode? }` (admins) or `{ schoolCode, staffNo, password }` (staff) → session. A computer signing in for the first time when the plan's computers are all in use gets `plan_limit`; for an admin, `details` has `canReplace: true` and `devices: [{ id, name, lastSeenAt }]`, and signing in again with `replaceDeviceId` removes that computer. |
| POST | `/auth/refresh` | public, rate-limited | `{ refreshToken }` → new session. Each refresh token works once. Reusing an old one signs that user out everywhere. |
| POST | `/auth/logout` | public | `{ refreshToken }` → 204 |
| GET | `/me` | signed-in | `{ user, school }` |
| PUT | `/me/password` | signed-in | `{ currentPassword, newPassword }` → 204. Signs out all devices. |

**Session:**
```json
{
  "accessToken": "…",
  "accessTokenExpiresIn": 900,
  "refreshToken": "…",
  "user": {
    "id": "…",
    "name": "…",
    "email": "…",
    "role": "school_admin",
    "appRole": "admin",
    "features": ["dashboard", "…"]
  },
  "school": { "id": "…", "code": "ACS", "name": "…", "status": "trial" }
}
```

## School and calendar

| Method | Path | Access | Notes |
|---|---|---|---|
| GET | `/school` | signed-in | profile, report-card settings, `currentTerm` |
| PUT | `/school` | settings | `{ name, motto?, address?, phone?, email?, reportNextTermName?, reportNextTermFeeMinor }` |
| GET | `/academic-years` | signed-in | years, each with its terms |
| POST | `/academic-years` | settings | `{ name: "2027/2028", startsOn?, endsOn?, termCount = 3 }` |
| PATCH | `/terms/:id` | settings | `{ name?, startsOn?, endsOn?, isCurrent: true? }` |

## Classes, subjects, people

| Method | Path | Access | Notes |
|---|---|---|---|
| GET | `/classes` | signed-in | with `studentCount`, `classTeachers`, `subjects` |
| POST / PATCH / DELETE | `/classes`, `/classes/:id` | classes | `{ name, level, section? }`. Delete is refused while active students remain. |
| PUT | `/classes/:id/subjects` | classes | `{ subjectIds: [...] }` replaces the class's list |
| GET | `/subjects` | signed-in | |
| POST / PATCH / DELETE | `/subjects`, `/subjects/:id` | subjects | `{ name, code }` |
| GET | `/parents?q=` | parents | with `studentCount` |
| GET | `/parents/:id` | parents | with `students` |
| DELETE | `/parents/:id` | parents | their children are kept and lose the link. To add or edit: [Saves](#saves) |
| GET | `/staff` | staff | with class and login details |
| POST / PATCH / DELETE | `/staff`, `/staff/:id` | staff | `{ name, jobTitle, phone?, email?, subject?, classId?, staffNo? }`. The staff number is automatic (`STF-0001`) unless given. Delete also disables their login. |
| GET | `/users` | users | login accounts |
| POST | `/users` | users | `{ name, role, password, email?, staffId? }`. Give at least one of `email` or `staffId`. Link `staffId` so the person can sign in with their staff ID. |
| PATCH | `/users/:id` | users | `{ name?, email?, role?, status? }`. The school always keeps at least one active admin. Changing the role or disabling the account signs that person out. |
| DELETE | `/users/:id` | users | |
| PUT | `/users/:id/password` | users | `{ newPassword }`. Signs that person out. |
| GET | `/devices` | users | computers that have signed in for the school |
| POST | `/devices/:id/revoke` | users | removes a computer: signs out everyone on it, and it can't sign in again |
| GET | `/students?classId&parentId&status&q` | students | `status` is `active` by default; use `all` for every status |
| GET | `/students/:id` | students | |
| DELETE | `/students/:id` | students:write | To add or edit: [Saves](#saves) |

## Assessment

New CA and exam scores are sent as [Saves](#saves).

Grading is the same as the desktop app:
- **CA total** = sum of scores ÷ sum of maximums × 50
- **Total** = CA + exam ÷ 2
- **Grades:** A ≥ 80, B ≥ 70, C ≥ 60, D ≥ 50, E ≥ 40, otherwise F

| Method | Path | Access | Notes |
|---|---|---|---|
| GET | `/ca-entries?classId&subjectId&studentId&termId` | ca-scores | |
| PATCH / DELETE | `/ca-entries/:id` | ca-scores | `{ score, maxScore? }` |
| GET | `/ca-scores?classId&subjectId&studentId&termId` | ca-scores | `caTotal` out of 50 per student and subject |
| GET | `/results?classId&subjectId&studentId&termId&allTerms` | results | each row includes `termName` and `academicYearName`. `allTerms=true` (with a `studentId`) returns the student's whole history. |
| DELETE | `/results/:id` | results | |

## Attendance

Registers are sent as [Saves](#saves).

| Method | Path | Access | Notes |
|---|---|---|---|
| GET | `/attendance?classId&date` | attendance | the class register for that day; `status` is null where not taken |
| GET | `/attendance/summary?studentId&termId` | attendance | `{ totalDays, present, absent, late, excused }` |
| GET | `/attendance/class-summary?classId&termId` | attendance | the same counts per student |

## Fees

A bill for one student and payments taken at the school are sent as [Saves](#saves).

| Method | Path | Access | Notes |
|---|---|---|---|
| GET | `/fee-items?termId` | billing | |
| POST / PATCH / DELETE | `/fee-items`, `/fee-items/:id` | billing | `{ name, amountMinor, termId?, classId?, isActive? }`. Leave `classId` empty for a fee every class pays. |
| GET | `/invoices?termId&classId&studentId&status&allTerms` | billing | `status` is `paid`, `part_paid`, `unpaid` or `all`. Each invoice includes `totalMinor`, `paidMinor` and `balanceMinor`. |
| GET | `/invoices/:id` | billing | with `lines` and `payments` |
| POST | `/invoices/generate` | billing | `{ termId?, classId?, dueOn? }` bills every active student from the fee items. Students already billed for the term are skipped. Returns `{ created }`. |
| POST | `/invoices/:id/void` | billing | `{ reason }`. Refused while the invoice has payments. |
| GET | `/payments?studentId&invoiceId&termId` | billing | |
| POST | `/payments/:id/reverse` | billing | `{ reason }`. Mistakes are reversed, never edited. Refused (409) for an online payment: refund it instead. |
| GET | `/fees/summary?termId&classId` | billing | `{ totalMinor, collectedMinor, outstandingMinor, invoiceCount }` |

## Online fee payments (Paystack)

Money goes straight to the school through its own Paystack subaccount. The parent pays the amount
plus Paystack's fee (1.95%), and the platform keeps 1.5% of the amount (`apps/api/src/fee-pricing.ts`).
Parents will pay from the parents' app (Phase 8); for now the school's accountant can start a
payment for a parent at the desk. A payment is recorded only once Paystack confirms it, with a
receipt number like any other payment; payments also carry `paystackReference`.

| Method | Path | Access | Notes |
|---|---|---|---|
| GET | `/payouts` | settings | `{ paymentsEnabled, pricing: { commissionPercent, paystackPercent }, account }`. `account` is null until set up; its number shows only the last 4 digits. |
| GET | `/payouts/banks?kind` | settings | `kind`: `bank` or `mobile_money`. Paystack's Ghana banks or MoMo providers: `[{ name, code, type }]`. |
| PUT | `/payouts` | settings | `{ kind, bankCode, accountNumber, accountName }`. Creates (or updates) the school's Paystack subaccount with the platform's 1.5% share. 400 when Paystack refuses the details. |
| GET | `/fees/online-price?amountMinor` | billing | `{ amountMinor, feeMinor, commissionMinor, chargedMinor }`: what the parent pays for that amount. |
| POST | `/fees/checkout` | billing | `{ invoiceId, amountMinor?, email? }` (amount defaults to the balance; email for Paystack's receipt, else the parent's, else the school's) → `{ reference, authorizationUrl, amountMinor, feeMinor, chargedMinor }`. `503 unavailable` until the school has a payout account. |
| POST | `/fees/checkouts/:reference/check` | billing | asks Paystack → `{ status: "pending" | "success" | "failed" | "abandoned", receiptNo, paystackStatus, creditMinor }`. `paystackStatus` is Paystack's own word when it was asked (`abandoned` while the payer hasn't paid, `ongoing` while a mobile money prompt waits); `creditMinor` is the part of a successful payment the bill no longer needed. Both apps read it with `@sms/shared/checkout`. |
| GET | `/fees/return?reference` | public | the page Paystack sends the payer's browser to; confirms the payment and shows the receipt number |
| POST | `/payments/:id/refund` | settings | `{ reason }`. Full refund of an online payment through Paystack; the payment becomes `reversed` (owed again) and the refund is tracked until Paystack's `refund.processed` / `refund.failed` webhook. |
| GET | `/fees/reconciliation` | billing | the last 14 daily checks: `[{ day, checked, matched, fixed, problems: [{ kind, reference, detail }], ranAt }]` |
| POST | `/fees/reconciliation` | billing | `{ day? }` (default yesterday): compares that day's Paystack payments with ours now. |

The same webhook (`POST /webhooks/paystack`) confirms fee payments (`charge.success` with
`metadata.purpose = "school_fee"`) and refunds. Once a day the API compares the previous day's
payments with Paystack: a payment Paystack confirmed but we missed is recorded, checkouts left
unfinished for over an hour are closed, and anything else is listed as a problem (also shown in
the school's notifications).

Paystack's money is always recorded. If the bill was paid meanwhile (cash at the office, say) or
voided, the payment is kept as credit on the pupil's account (on no bill) instead of pushing the
bill below zero; if it pays more than was left, it goes on the bill and the excess shows as credit.
Either way the parent's "Payment received" notification says so, and the school sees it in its
notifications (`credit`).

## Saves

Every save that also works offline goes through one route, whether someone is waiting at the form or
the change waited on the computer ([why](adr/0001-every-save-goes-to-this-computer-first.md)). A new
bill for one student goes the same way, but only online. There is no other way to make these changes.

| Method | Path | Access | Notes |
|---|---|---|---|
| POST | `/sync/push` | signed-in (each change checks its own permission) | `{ deviceId?, operations: [{ opId, type, payload, madeAt?, atForm? }] }` (max 100). Returns `{ results: [{ opId, status, result?, conflicts?, leftOut?, error?, replayed? }] }`, in the same order. |

- `opId`: the change's permanent id, made on the desktop. Sending the same one again never saves it
  twice: it returns the stored answer with `replayed: true` (without embedded photos).
- `madeAt`: when the change was made. A time in the future counts as now, and so does any time with
  `atForm`. Responses carry the server's
  clock in the `Date` header, so a desktop can correct its own.
- `atForm`: someone is still at the form. See "Saving for some of the pupils" below.

| Type | Access | Payload | Notes |
|---|---|---|---|
| `attendance.save` | attendance | `{ classId, date, termId?, records: [{ studentId, status }] }` | `status` is `present`, `absent`, `late` or `excused`. Saving the same day again updates it: for each student the mark taken later (`madeAt`) is kept, whichever arrives first. Returns `{ saved, keptLater: [studentId] }` |
| `ca.add` | ca-scores | `{ subjectId, assessmentType, maxScore, termId?, entries: [{ id?, studentId, score }] }` | a whole class at once. Returns the entries added |
| `result.save` | results | `{ subjectId, termId?, entries: [{ studentId, ca (0–50), exam (0–100), base }], force? }` | creates or updates each result. `base` is the result last seen, `{ ca, exam }` or null: a conflict if the server's result changed since. Returns `{ saved }` |
| `student.create` | students:write | `{ id, name, gender, dateOfBirth, classId, parentId?, phone?, address?, photoUrl?, admittedOn?, studentNo? }` | the student number is given on arrival (`<SCHOOLCODE>-<year>-0001`) unless there is one |
| `parent.create` | parents | `{ id, name, phone, email?, address?, photoUrl? }` | |
| `student.update` / `parent.update` | students:write / parents | `{ id, changes, before?, force? }` | `changes` takes the same fields, and `status` for a student. Field by field. A field equal to its `before` was not changed by the person and is ignored. A field someone else changed since `before` comes back as a conflict; the rest are saved. Returns the record as it is now |
| `invoice.create` | billing | `{ id, studentId, termId?, dueOn?, notes?, lines: [{ description, amountMinor, feeItemId? }] }` | bills one student. The desktop only sends it online |
| `payment.record` | billing | `{ id, studentId, amountMinor, method, invoiceId?, paidAt?, notes? }` | gives a receipt number (`RCT-000001`); provisional unless `atForm`. More than the invoice's balance is rejected. The parent is notified |
| `payment.handBack` | billing | `{ studentId, amountMinor, refusedOpId?, reason?, note? }` | records (in the audit log) that money from a refused `payment.record` was handed back, so it is accounted for |

When the person decides that their version of a conflict should stay, the desktop sends a new change
with only the parts they chose, and the other person's version as `before` (or `base`). If it was
changed yet again, that is a new conflict. `force: true` on an edit or mark sheet overwrites whatever
is there; only desktops from before December 2026 use it.

| Status | Meaning |
|---|---|
| `applied` | saved |
| `conflict` | someone else changed part of it meanwhile. That part was not saved, the rest was |
| `rejected` | not allowed or not valid; `error` explains. Nothing was saved |
| `failed` | the server went wrong on this change. Nothing was saved, the other changes went on, and the same change can be sent again |

If the database can't be reached the whole request fails (`500`): send everything again later.

**Saving for some of the pupils.** A register or scores may name pupils who have since moved class,
or who are not on the records. With `atForm` nothing is saved and the change is rejected, so the
person can put it right; the refusal is not stored, so the same change can still be sent without
`atForm`. Without it, everyone else is saved. Either way those pupils are listed in
`leftOut: [{ studentId, name, reason: "moved" | "not_found", className }]` (in `error.details` when
rejected). A change nobody fits is always rejected.

## Subscription

Schools pay for one period of a plan at a time through Paystack checkout (mobile money, card or
bank). Plans come from `apps/api/src/plans.ts`.

| Method | Path | Access | Notes |
|---|---|---|---|
| GET | `/billing` | signed-in | `{ access, endsAt, lockedFrom, plan, usage: { seats, devices, students }, paymentsEnabled }`. `access`: `full`, `read_only`, `locked` or `suspended`. `plan.isTrial` during the free trial. |
| GET | `/billing/plans` | subscription | plans on sale: `{ id, code, name, priceMinor, currency, billingInterval, seatLimit, deviceLimit, studentLimit }` (`studentLimit: null` = no limit). `billingInterval`: `monthly`, `quarterly`, `termly` (4 months), `biannually`, `annually`. |
| POST | `/billing/checkout` | subscription | `{ planId }` → `{ reference, authorizationUrl }`. Open the URL for the payer. `503 unavailable` if Paystack is not set up. |
| POST | `/billing/payments/:reference/check` | subscription | asks Paystack about the payment → `{ status: "pending" | "success" | "failed", billing }` |
| GET | `/billing/payments` | subscription | the last 50 payments, newest first |
| GET | `/billing/return?reference` | public | the page Paystack sends the payer's browser to; confirms the payment and says so |
| POST | `/webhooks/paystack` | public, signed | Paystack events, checked against `x-paystack-signature` (HMAC-SHA512 of the body with the secret key). Each event body is processed once; `charge.success` for a subscription payment confirms it. |

A confirmed payment moves the school onto the plan it paid for at once and extends `endsAt` by one
period, counted from the current `endsAt` if that is still ahead (paying early loses no days),
otherwise from the payment.

## Year-end, reports, dashboard

| Method | Path | Access | Notes |
|---|---|---|---|
| POST | `/promotions` | promotion | `{ classId, nextClassId \| null, repeatStudentIds }`. Use `null` to graduate the class. Returns `{ promoted, graduated, repeated }`. |
| GET | `/students/:id/report-card?termId` | reports | school header, term, results, `average`, `position` and `classSize`, billing, attendance. The position is within the class the results were recorded in, and tied students share a place (1, 2, 2, 4). |
| GET | `/dashboard?termId` | dashboard | totals, gender, enrolment by class, fees, fees by class, top 5 students |
| GET | `/notifications` | dashboard | worked out from the school's data: recent absences, unpaid fees, low averages, teachers without a class, empty classes, students without a parent, and credit to sort out (`credit`: online payments or offline cash kept on no bill, and overpaid bills) |
| GET | `/health` (no `/v1`) | public | `{ "status": "ok" }` |

## Notices to parents

| Method | Path | Access | Notes |
|---|---|---|---|
| GET | `/notices` | notices | the school's last 50 notices with `pushSent`, `smsSent`, `smsFailed` |
| POST | `/notices` | notices | `{ kind: "general" \| "pta" \| "event" \| "emergency", title, body, classId? }` (no `classId`: every parent in the school). Sends a push notification to parents' phones; emergencies also by SMS (Arkesel) to each parent number once. → `201` with the counts, `parentsReached` and `smsAvailable`. |

## Parents' app

Parents sign in with their phone number and a 6-digit code sent by SMS. Their account belongs to no
school: it is linked to every school's parent record with that number (compared as `233XXXXXXXXX`),
so one app shows all their children. Parent tokens work only on these routes (`access: parent`);
staff tokens are refused here.

| Method | Path | Access | Notes |
|---|---|---|---|
| POST | `/parent/auth/request-code` | public, rate-limited | `{ phone }` → always the same answer, whether or not the number is known; texts a code (10 minutes, 5 tries) only to known numbers. At most 5 codes per number per hour. `503` when SMS is not set up. |
| POST | `/parent/auth/verify` | public, rate-limited | `{ phone, code }` → `{ accessToken, accessTokenExpiresIn, refreshToken, parent }` |
| POST | `/parent/auth/refresh` | public, rate-limited | `{ refreshToken }` → a new pair (parent tokens only). Sign out with `POST /auth/logout`. |
| GET | `/parent/me` | parent | `{ parent, children: [{ id, name, studentNo, className, schoolId, schoolName, … }] }` (active children in open schools; new children are linked by phone automatically) |
| GET | `/parent/children/:id` | parent | `{ currentTerm, attendance, owedMinor, latestResults }` |
| GET | `/parent/children/:id/attendance?termId` | parent | `{ term, counts, days: [{ date, status }] }` |
| GET | `/parent/children/:id/results` | parent | published terms only: `[{ termId, termName, academicYear, average, position, classSize, results, hasReportCard }]` |
| GET | `/parent/children/:id/report-cards/:termId` | parent | the published report card PDF |
| GET | `/parent/children/:id/fees` | parent | `{ onlinePayments, pricing, invoices: [{ …, lines, payments }] }` |
| POST | `/parent/invoices/:id/checkout` | parent | `{ amountMinor?, email? }` → `{ reference, authorizationUrl, amountMinor, feeMinor, chargedMinor }` (same flow as the school's online payments) |
| POST | `/parent/checkouts/:reference/check` | parent | `{ status, receiptNo, paystackStatus, creditMinor }` (as `/fees/checkouts/:reference/check`) |
| GET | `/parent/notices` | parent | notices to the whole school of any child, or to a child's class (last 50) |
| PUT / DELETE | `/parent/push-token` | parent | `{ token, platform: "android" \| "ios" }`: the Expo push token of this phone |

Push notifications go to parents when: a notice is sent, a payment is recorded for their child (taken at
the school, paid online, or found by the daily check with Paystack), and a term's results are published.

## Reports built in the background

Report cards and fee statements for a class or the whole school are built by a worker (inside the
API process for now) and kept in file storage (Cloudflare R2, or `STORAGE_DIR` when R2 is not set
up) for 7 days. The PDFs come from `packages/reports`, the same templates the desktop uses. Each
school has at most 2 jobs running at once.

| Method | Path | Access | Notes |
|---|---|---|---|
| POST | `/reports/jobs` | reports | `{ kind: "report_cards" \| "fee_statements", termId?, classId? }` (no `classId`: the whole school; fee statements also need billing access) → `202` with the job (`status: "queued"`). |
| GET | `/reports/jobs` | reports | the school's last 20 jobs: `{ id, kind, status, termId, termName, classId, className, progress, total, fileName, fileSize, error, createdAt, finishedAt }`. `status`: `queued`, `running`, `done`, `failed` (`error` says why), `expired` (file removed after 7 days). |
| GET | `/reports/jobs/:id/file` | reports | the PDF (`Content-Disposition: attachment; filename="…"`). 400 until it is ready. |
| GET | `/terms/:id/publication` | reports | `{ termId, publishedAt, reportCards, job }` |
| POST | `/terms/:id/publish-results` | settings | marks the term's results published and builds every student's report card (students with results) for the parents' app (Phase 8). Publishing again rebuilds them. |
| POST | `/terms/:id/unpublish-results` | settings | hides them from parents again; the cards are kept |
