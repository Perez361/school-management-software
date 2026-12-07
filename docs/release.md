# Releasing and running the platform (Phase 9)

## 1. Desktop app updates

Installed apps check GitHub Releases for a newer version (on start, then every 6 hours, and from
**Settings → App Updates**), download it, and install it after the user clicks **Install and
restart**. Updates are signed: an app only installs a release signed with your updater key.

### One-time setup (you)

1. Make the updater key pair (keep the private key and its password safe: losing them means
   installed apps can never be updated again):
   ```powershell
   pnpm --filter @sms/desktop tauri signer generate -w "$env:USERPROFILE\.tauri\sms-updater.key"
   ```
2. In GitHub → the repository → **Settings → Secrets and variables → Actions**, add:
   - `TAURI_SIGNING_PRIVATE_KEY`: the contents of `sms-updater.key`
   - `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`: its password (empty if you set none)
   - `SMS_UPDATER_PUBKEY`: the public key the command printed (also in `sms-updater.key.pub`)

Builds made without the key (your local `pnpm tauri:build`) have no updater and keep working as
before. Computers running such a build need the first signed release installed by hand once;
after that they update themselves.

### Each release

```powershell
pnpm release:desktop 0.2.0
git commit -am "chore: desktop 0.2.0"
git tag desktop-v0.2.0
git push origin master desktop-v0.2.0
```

The **Release desktop app** workflow builds the installer on GitHub and makes a **draft** release
with the setup file and `latest.json`. Check it, edit the notes (shown to users), then press
**Publish**: installed apps see it within hours.

### Windows code signing (D19)

Until the installer is signed with a code-signing certificate, Windows SmartScreen warns
"unknown publisher" on install. When you buy one, the certificate is added to the release
workflow; the updater signing above is separate and already covers updates.

## 2. API deploys

Every push to `master` that changes `apps/api` or `packages/` redeploys the API on Render. The start
command runs `pnpm migrate up` first, so the database is updated before the new version serves.

- Check a deploy: `https://sms-api-bidh.onrender.com/health/ready` answers
  `{"status":"ok","database":"ok"}`.
- **Staging:** test on your computer against the Neon `dev` branch (`pnpm --filter @sms/api dev`)
  before pushing. A second Render service on the `dev` branch can be added later as a shared
  staging server.

## 3. Backups and restoring

- **Neon point-in-time restore** (first choice after a mistake): Neon console → the project →
  **Restore**, or create a branch "as of" a time before the mistake and point the API at it. How far
  back you can go depends on your Neon plan's history window.
- **Nightly exports** (once R2 is set up): every table as gzipped JSON lines in
  `backups/<date>/` in the R2 bucket, with `manifest.json` listing row counts. Kept 30 days. They
  survive losing the Neon project and are a copy of the data you can take anywhere. Each backup is
  dated, so the matching schema is the code in git at that date.

## 4. Monitoring

- **Uptime:** add a free monitor (e.g. UptimeRobot or Better Stack) on
  `https://sms-api-bidh.onrender.com/health/ready` every 5 minutes, with email alerts. On Render's
  free plan this also keeps the API awake (one service running all month fits the free hours).
- **Logs:** Render → `sms-api` → **Logs**. Worth searching for: `unhandled error`,
  `fee reconciliation`, `nightly backup`, `report worker error`.
- **Payments:** problems the daily payment check finds appear on each school's Billing page and
  in its notifications; Paystack's dashboard shows every transaction.
- **Render** emails you when a deploy fails; **Neon** can alert on usage limits (Settings →
  Billing).

## 5. Go-live checklist

**Your decisions first**
- [ ] **D5 product name**: app names, installer name, the parents' app identifier
  (`com.schoolplatform.parents` is a placeholder and cannot change once in the stores).
- [ ] **D18 data protection**: registration with Ghana's Data Protection Commission (get legal
  advice) before taking paying schools.
- [ ] **D19 code-signing certificate** for the Windows installer.
- [ ] **D20 pilot school(s)** and the pilot terms (price, free term?).
- [ ] **D10 plan prices** in `apps/api/src/plans.ts` (the local test prices are not committed).

**Render `sms-production`**
- [ ] `PAYSTACK_SECRET_KEY`: the **live** key (`sk_live_…`), and the live webhook URL
  `https://sms-api-bidh.onrender.com/v1/webhooks/paystack` in Paystack.
- [ ] `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET` (report files and
  nightly backups).
- [ ] `SMS_API_KEY`, `SMS_SENDER_ID` (Arkesel, approved sender ID).
- [ ] `API_PUBLIC_URL=https://sms-api-bidh.onrender.com`.
- [ ] Consider Render's paid plan: no sleeping, and migrations can move to a pre-deploy step.

**Apps**
- [ ] First signed desktop release published (section 1); install it at the pilot school.
- [ ] Parents' app built with EAS and published to Google Play and the App Store (docs/mobile.md).

**Onboarding the pilot school**
1. Install the desktop app; **Set up a new school** (admin account, school code).
2. Settings: school details and logo, academic calendar, **Online Fee Payments** payout account.
3. Classes, subjects, students (with each parent's phone number), staff and their logins (Users).
4. Billing: fee items for the term, bill the classes.
5. One real low-value online payment end to end; check the receipt and the next day's payment check.
6. Parents install the app and sign in with the phone number the school has.

**The first two weeks** (Phase 9 is done when two weeks pass without data problems)
- Daily: uptime monitor green, Render logs free of `unhandled error`, the Billing page's payment
  check clean, nightly backup logged.
- Weekly: compare a class's attendance, results and fee totals in the app with the school's paper
  records.
