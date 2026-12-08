# Phase 2: Sawa Sawa Champions module

Base: `feat/phase-1-core-platform`. That branch sits on `docs/phase-0-architecture-audit`, which sits on `hotfix/roles-email-hardening`, which is based on `master`. Review and merge in that order.

## Summary
This adds the Sawa Sawa Champions module at `/sawasawa`, built on the Phase 1 core platform. It covers every section of brief §2:

- **Roles (§2.1):** `ssc`, `partner_supervisor`, `coordinator`, `me_officer`, `programme_officer` and `viewer`, enforced in the database. People ask to join, and their organisation's supervisor approves the request.
- **Registry and training (§2.2):**
  - Champions, including CSV import for the 15 pilot champions. Accounts link by email when the champion signs up.
  - Cohorts and training cycles: applications, shortlisting, daily attendance and assessments.
  - The certification rule, with coordinator overrides that are audited.
  - Certificate PDFs, and a public check page at `/sawasawa/verify/<code>`.
- **Cases (§2.3):**
  - Statuses move forward only, and every change is logged. Late entries need a reason.
  - Referrals to a provider directory, and a completeness checklist.
  - **The 48-hour clock** alerts at 24h and 36h and marks a breach at 48h.
  - **Survivor name and contact** are encrypted in a schema the API cannot reach. Only the handling SSC and their supervisor can read them, and every read is audited.
- **Engagement (§2.4):**
  - Sensitisation sessions, recorded as a headcount by sex and age or as named attendees.
  - Coordination meetings, with minutes attached.
  - Anonymous awareness surveys, with the pass rule.
- **Sustainability (§2.5):** entities, partnerships and resources mobilised. UGX totals are kept, and the independent-activity flag is recorded.
- **Coordination (§2.6):** implementation plans with approve or return and a logged history. A workplan tracker is seeded with Aug 2026 – Jul 2027 placeholders.
- **Indicators (§2.7):** all 16, calculated on the server from minimal rows. Numbers under 5 are hidden for SSCs and viewers.
- **Dashboards and exports (§2.8):**
  - An SSC home page.
  - A dashboard of targets against actuals with breakdowns, plus an activity log for coordinators and M&E officers.
  - Monthly, quarterly and annual packs in PDF and Excel. Every export is audited.
- **Field use (§2.9):** installable on a phone (manifest and a service worker scoped to `/sawasawa`). Drafts survive a dropped connection, and the app warns before you leave unsaved entries. English and French.

Full details: [docs/sawasawa.md](../sawasawa.md).

## What existing users will notice
- **Nothing, unless they open `/sawasawa`.** RePropulse and Scorecard pages, URLs, data and permissions are unchanged.
- **Anyone signed in who opens `/sawasawa`** sees only a "request to join" page until they hold a role.
- **Users with a Sawa Sawa role** see it in the module switcher (from Phase 1).

## Migrations (apply in this order, after all Phase 1 migrations)

| # | File | What it does | Touches existing data? |
|---|---|---|---|
| 1 | `20261208090000_ssc_roles_and_settings.sql` | The 6 roles in the role catalogue; 3 settings in `core_settings` (coordinators may edit them, and edits are audited); role helper functions; join requests; 5 notification types | No. Redefines Phase 1's `core_can_manage_indicators` so Sawa Sawa M&E officers and coordinators can set Sawa Sawa targets (admins as before) |
| 2 | `20261208090100_ssc_registry_and_training.sql` | Champions, cohorts, training cycles, applications, participants, attendance, assessments, certifications; certification rule, override and public check | No |
| 3 | `20261208090200_ssc_cases.sql` | The `ssc_private` schema (survivors, encrypted); cases, case events, case types (placeholder list), providers, referrals; the 48-hour scan; completeness | No |
| 4 | `20261208090300_ssc_engagement_sustainability_workplan.sql` | Sessions, attendance, meetings, surveys, dialogue guides; entities, partnerships, resources; plans and plan events; workplan; retention; the activity log | No. Redefines Phase 1's `core_file_access` to add the Sawa Sawa file rules; RePropulse and Scorecard rules are unchanged |
| 5 | `20261208090400_ssc_indicators.sql` | The 16 indicators; adds indicator type `sum`; `ssc_indicator_rows` (service role only) | No. Replaces Phase 1's indicator type check with one that also allows `sum` |

Every migration is additive. No existing table, column or route is dropped or renamed. The only existing objects these files replace are three Phase 1 functions and a constraint, none of them live yet, and the replacements keep the old behaviour. Each file's header lists its rollback.

## Deploy order
1. **Apply everything before this PR** (hotfix, Phase 0, Phase 1), as its own PR doc says.
2. **Apply migrations 1–5 above** in the SQL Editor, in order.
3. **Set up the survivor key and deploy `ssc-survivor`.** See [docs/sawasawa.md → One-time setup](../sawasawa.md#one-time-setup). Keep a copy of the key in the password manager: if it is lost, stored survivor details cannot be recovered.
4. **Redeploy `indicators` and deploy `scheduler`:**
   ```
   npx --yes supabase@2 functions deploy indicators --project-ref zvaurxgtttrgyvjzoedc --use-api
   npx --yes supabase@2 functions deploy scheduler --no-verify-jwt --project-ref zvaurxgtttrgyvjzoedc --use-api
   ```
5. **Do the scheduler setup** ([docs/scheduler.md](../scheduler.md)), then create the two schedules ([docs/sawasawa.md → Scheduling the jobs](../sawasawa.md#scheduling-the-jobs)).
6. **Grant the first roles** on Admin → Module roles: at least one coordinator, plus the partner supervisors for each organisation.
7. **Merge this PR.**

## Risk to existing data
- **Low. Nothing existing is written to.** The new tables are all `ssc_*`, plus the `ssc_private` schema.
- **Replaced Phase 1 functions keep their old answers:**
  - `core_file_access` gives RePropulse and Scorecard the same results as before. `coreFiles.test.ts` still passes.
  - `core_can_manage_indicators` keeps admins and adds two Sawa Sawa roles, for Sawa Sawa indicators only.
- **Survivor data cannot leak into the rest of the app:**
  - It is in a schema the API does not serve.
  - Only the `ssc-survivor` function reads it, after checking the caller.
  - The isolation test fails if any other code names it.
  - The audit log and notifications never contain it.
- **App routing:** `App.tsx` now sends every `/sawasawa/*` URL to the module and adds the public `/sawasawa/verify/:code` route. No other route changed.
- **Shared role helper:** `ORGANISATION_SCOPED` in `moduleRoles.ts` gains `sawasawa:ssc` and `sawasawa:partner_supervisor`, which affects Sawa Sawa grants only.
- **Service worker:** it is scoped to `/sawasawa` and cannot affect other pages. It never caches Supabase responses.

## Tests
- **Results:**
  - `npm test`: 326 passing.
  - Type errors stay at the baseline of 38.
  - Lint finds no new problems on changed lines.
  - `npm run build` passes.
  - `vite.config.ts` now caps test workers at 4. With every database test starting its own in-memory Postgres, the full run ran out of memory on an ordinary laptop.
- **Database tests on PGlite (`src/test/db/ssc/`):**
  - `roleMatrix.test.ts` (19 tests): **the role matrix.** For each role it checks what can be read and written for cases, referrals, survivors, champions, training, sessions, meetings, surveys, sustainability, plans, settings and files. Users with only RePropulse or Scorecard roles see no Sawa Sawa rows.
  - `cases.test.ts` (12 tests):
    - The status flow and its event log, backdating, referrals and completeness.
    - The survivor store: no direct access, and who may authorise reads.
    - **48-hour alerts:** the 24h, 36h and 48h stages with the right recipients, the breach recorded once, and configurable stop types.
  - `training.test.ts` (6 tests): the certification rule, overrides plus audit, the public certificate check, and join approve and reject.
  - `coordination.test.ts` (7 tests): plan review, file access by entity type, retention, the activity log, and no survivor data in the audit log.
  - `indicators.test.ts` (23 tests):
    - **One end-to-end test per indicator,** with hand-counted values.
    - Scope per role, and suppression.
    - The rows contain no personal data.
    - Only the service role can call `ssc_indicator_rows`.
- **Pure logic (Vitest):**
  - `sscSurvivor.test.ts`: encryption round trip, tamper and wrong-pseudonym detection, input limits, and authorisation before storage.
  - `sscJobs.test.ts`: alert stages, recipients, dedupe keys, and messages that name the case number only.
  - `sscFrontend.test.ts`: the UI's copy of the clock and status rules, date ranges, CSV import checks, screen access per role, and export pack contents.
- **`moduleIsolation.test.ts`** still passes. Nothing outside the module names survivor storage.

## Manual test steps (after deploy, on the Vercel preview)
Use test accounts. Never use real survivor details on the preview.

1. **Existing users:** as a moderator, RePropulse works as before. As a Scorecard editor, the Scorecard works as before.
2. **Join:**
   - As a user with no Sawa Sawa role, open `/sawasawa` and ask to join an organisation.
   - As that organisation's supervisor, approve it on Registrations.
   - The user now sees the SSC home page.
3. **Case and clock:**
   - As the SSC, record a case identified 30 hours ago. The form asks for a late-entry reason.
   - Open the case: the clock shows the 24h stage.
   - Run the job by hand (the `net.http_post` check in `docs/scheduler.md`, with `{"job":"ssc-rapid-response"}`). The SSC gets one notification. Run it again: no second notification.
4. **Survivor privacy:**
   - **SSC:** on the case, "Show name and contact" works, and Admin → Audit log shows a `view` entry.
   - **Second SSC in the same organisation:** cannot open the case.
   - **Coordinator:** sees the case with its pseudonym, but no name and no reveal button.
   - **M&E officer or viewer:** has no Cases page.
5. **Training:**
   - As coordinator, create a 2-day initial cycle, enrol the SSC, mark both days present and score above the pass mark.
   - Work out certification, then download the certificate.
   - Open `/sawasawa/verify/<code>` signed out: it shows the name and "valid".
6. **Engagement:** record a session by headcount, a meeting with action points, and two surveys (one passing). The Engagement lists show them.
7. **Dashboard and exports:**
   - **As M&E officer,** the dashboard shows all 16 indicators. Breakdown works.
   - **As viewer,** values under 5 show as hidden.
   - **Export the quarterly pack** in PDF and Excel. Both show the same numbers, and the audit log records both.
8. **Phone:**
   - On Android Chrome, open `/sawasawa` and install it.
   - Turn on airplane mode and reopen: the app shell loads, and pages show "We could not load this" with a Try again button, instead of the browser's offline page.
   - Start a case, lose the connection and come back: the draft is kept, except the survivor's name and contact.

## Brief vs. code: conflicts and the choice made
1. **Who reads cases:** the brief gives the coordinator "oversight". Coordinators can read every case with its pseudonym, but cannot change cases and never see survivor identity. M&E officers, programme officers and viewers have no case rows at all, only indicator totals. This is the more protective reading.
2. **Encryption:**
   - **What the brief asks:** survivor data must be protected, but it gives no mechanism.
   - **What was built:** field encryption, with the key held only in the Edge Function, inside a non-exposed schema.
   - **Why not database-side encryption (pgsodium/Vault):** it would put the key in the same database as the data.
3. **Drafts on the phone:** the brief wants drafts to survive lost signal. Survivor name and contact are **never** saved in a draft, so a lost or shared phone exposes no identity. The SSC re-enters them.
4. **PWA:**
   - **Plan:** use `vite-plugin-pwa`.
   - **Built instead:** a small hand-written service worker, scoped to `/sawasawa`, with no new dependency.
   - **Why:** the plugin would have taken over the whole site. It also caches nothing from Supabase.
   - **Phase 3:** full offline entry with a sync queue.
5. **Cron schedules:** these are not created by migration, because they read secrets from Vault. The SQL is in `docs/sawasawa.md`, ready to run.
6. **M&E officer "audits":** this is read as the Sawa Sawa activity log (who did what and when). It shows no changed values, so it cannot reveal case contents. The full audit log stays admin-only.

## Open questions
1. **48-hour clock:** which first-response types stop it? The default is all three (`sawasawa.rr_stop_types`, editable in Settings).
2. **Active SSC:** is 90 days without a case, session or meeting the right definition? It is editable in Settings.
3. **Case types:** what is the real taxonomy? A placeholder list is seeded.
4. **Targets and baselines:** these are needed for all 16 indicators. None are seeded. M&E officers can enter them once the values are known.
5. **Indicator owners:** who owns the indicators the MEAL framework leaves unassigned? `owner` is empty.
6. **Age bands:** under 15, 15–19, 20–24, 25–49, 50+, not stated. Do these match the programme's reporting bands?
7. **Currency:** resources in other currencies count toward SSC-O4-5 only once their UGX value is entered. Is UGX the right reporting currency for Malawi and Zimbabwe later?
8. **M&E officer audit scope:** is the activity log (no changed values) enough, or do M&E officers need more?
9. **PWA:** is the shell-only offline mode enough for the pilot, or is offline entry needed before Phase 3?
10. **District list:** `core_districts` is still empty (Phase 1, open question 2). The district fields stay optional until it is seeded.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
