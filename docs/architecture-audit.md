# Architecture audit (Phase 0)

Purpose: describe the system as it is, before the Sawa Sawa Champions (SSC) module and the shared platform layer are built, and recommend what to reuse, extend or build. This document changes nothing.

Method: read-only review of the repository at the head of `hotfix/roles-email-hardening` (December 2026). The live database was **not** queried; where the repository and production may differ, it says so. File references are `path:line`.

## Summary

| The brief assumed | What the repository shows |
|---|---|
| Prisma, possibly `multiSchema` | **No Prisma.** Schema changes are hand-written SQL in `supabase/migrations/` (147 files). |
| Next.js / route handlers / server actions | **None.** A Vite + React 18 single-page app (`react-router-dom` 6). The browser queries Supabase directly. |
| Server-side role checks | **Postgres row-level security (RLS) and `SECURITY DEFINER` functions** are the only enforcement layer, plus five Edge Functions. |
| Organisation tenancy | **No organisations table.** Organisation is free text; partner scoping is keyed on email domain. |
| Self-registration with admin approval | Self-registration **without** approval. Roles come from email allow-lists hard-coded in the database. |
| Scorecard in its own schema or database | Tables in **`public`**, prefixed `scorecard_`. |
| Email only, maybe no scheduler | Email via Resend. **pg_cron is installed** and runs two jobs; neither sends email. |
| No audit log, file uploads or notifications | **All three partly exist**: an editable `audit_logs` table, per-feature storage buckets without a files table, and an unused `notifications` table. |
| Excel import and export | **CSV only.** No `.xlsx` support anywhere. |

The two most serious findings, admin self-escalation and an open email relay, are fixed in the hotfix PR that precedes this one (`docs/pr/hotfix-roles-email-hardening.md`).

## 1. Folder structure, routing and modules

- **Stack** (`package.json`): Vite, React 18, react-router-dom 6, Tailwind, `@supabase/supabase-js` 2, i18next (English and French), recharts, `@tremor/react` (layout components only), `@visx/geo`, `cobe`, jspdf + jspdf-autotable, papaparse, react-dropzone, Sentry. Hosted on Vercel as static files (`vercel.json`: one SPA rewrite plus security headers; no `/api`, no crons).
- **Layout**: `src/components/` (pages and widgets, one flat folder plus `forms/`, `landing/`, `legal/`, `charts/`, `ui/`), `src/lib/` (Supabase client, helpers, `data/` access layer), `src/hooks/`, `src/i18n/`, `src/constants/`, and `src/scorecard/` (the only feature in its own folder: `pages/`, `components/`, `lib/api.ts`, `lib/scoring.ts`, `lib/export.ts`, `types/`).
- **Routing** (`src/App.tsx`):
  - Real routes: `/reset-password`, `/scorecard/analysis`, `/scorecard/analysis/country/:countryId`, `/terms-of-use`, `/privacy-policy`, and `*` → `DashboardApp`.
  - Inside `DashboardApp`, the **tab is the URL path**: `activeTab = pathname.slice(1)` and a `switch` picks the component. Tabs: dashboard (`/`), analytics, cases, rapid-response, submit-case, submit-judgment, bulk-upload-cases, moderation, moderator-admin, admin-management, scorecard, scorecard-editor-admin, laws, judgments, resources, settings, upload-case. Unknown paths show `PageUnavailable`.
  - Pages are lazy-loaded (`lazyWithRetry`, `src/lib/chunkRecovery.ts`) and wrapped in per-tab error boundaries.
- **How the scorecard is mounted**: in two ways. The public analysis pages are top-level routes wrapped in `PublicScorecardChrome`. The editor (`/scorecard`) and its admin screen (`/scorecard-editor-admin`) are dashboard tabs gated by the `is_scorecard_editor` flag and `can(..., 'scorecard-editor:grant')`. It has its own data file (`src/scorecard/lib/api.ts`) and i18n namespace, and reuses `countries` and the shared UI kit.
- **Modules today**: there is no module concept: no registry, no per-module routes or roles. Navigation is hard-coded arrays in `src/components/Navbar.tsx` (main items, Library, New and Admin menus). `src/lib/routePrefetch.ts` keeps a separate, hand-maintained list that is already missing the scorecard tabs.

## 2. Database and "Prisma" setup

- **No Prisma, no ORM.** Every schema change is a SQL file in `supabase/migrations/`, applied by `supabase db push` or the SQL Editor (`docs/DATABASE_GOVERNANCE.md`). There is no generated TypeScript schema; types are hand-written per feature.
- **One database, one schema in use.** Everything the app uses is in `public`. The client is created with `schema: 'public'` (`src/lib/supabase.ts`). `supabase/config.toml` exposes `public` and `graphql_public` to the API.
- **Scorecard**: five tables in `public` (`scorecard_pillars`, `scorecard_indicators`, `scorecard_submissions`, `scorecard_indicator_scores`, `scorecard_pillar_results`), created in `20261001075948_create_scorecard_schema.sql`. Same database, same schema, separated only by name prefix and RLS.
- **The migrations cannot rebuild the database.** `cases`, `countries`, `notifications`, `notification_queue`, `moderators`, `metrics`, `reports`, `services`, `transfer_logs`, `comments` and `resources` are referenced but never created in a migration. So are the policy "Users can read approved or own cases" and the index `cases_user_id_idx`. A fresh `supabase db reset` fails. This matters for every later phase: database tests cannot start from the migration history.

## 3. Authentication, roles and organisation scope

- **Auth is Supabase Auth.** Sign-up and sign-in go through two Edge Functions, `auth-signup` and `auth-login`, which rate-limit per email and IP and then forward to GoTrue (`src/components/Auth.tsx:269,333`). A database trigger creates the profile (`handle_new_auth_user`, latest in `20261120130000_public_reach_countries.sql`).
- **No account approval.** New accounts are usable immediately (`registrationSuccess` text, `src/i18n/locales/en.json`). The "pending" and "approval" machinery (`pending_cases`, `pending_judgments`, `pending_submissions`) is for submitted content, not users.
- **Where roles live**: flags on `profiles`: `is_moderator`, `is_admin` (`20260903080000`), `is_scorecard_editor` (`20261001075948`), and `role` (`user | expert | admin`). They are set on insert by `auto_grant_moderator_to_approved_emails()` from three **email lists hard-coded in the database** (latest `20261001080030`): 17 moderator emails plus any `@afyanahaki.org`, three admins and three scorecard editors. Admins change flags later through `admin_set_moderator`, `admin_set_admin` and `admin_set_scorecard_editor`.
- **Role helpers in SQL**: `current_user_is_moderator()` (moderator or admin), `current_user_is_admin()`, `is_moderator()`, `is_afyanahaki_moderator()` (moderator with an `@afyanahaki.org` email), `is_partner_moderator()` (moderator without one), `is_scorecard_editor()`.
- **Client side**: `src/lib/permissions.ts` (`can()`, roles member/moderator/admin) and `src/hooks/useModeratorStatus.ts`, which reads the three flags. These only hide UI; the database enforces.
- **Organisation scope**:
  - There is **no organisations table**. A user's organisation is free text in `profiles.organization`, chosen from `src/constants/organizations.ts` (20 names) or typed under "Other", and editable by the user (`ProfileSettingsForm.tsx`). Cases record a free-text `partner`.
  - Scope is enforced by **RLS keyed on email domain, not organisation**. Afya na Haki moderators see all cases. Partner moderators see only cases they uploaded, capped by restrictive policies (`20261120140000`). Everyone signed in can read approved cases.
  - The old organisation allow-list in `is_restricted_organization()` (`20251204050602:88`) uses names that don't match the constants (`Femme Forte Uganda` vs `FEMME FORTE`, `WLSA` vs `WSLA`). No policy uses it any more.

## 4. Row-level security

- **RLS is enabled** in migrations on: `profiles`, `projects`, `data_entries`, `case_summaries`, `expert_commentaries`, `law_documents`, `case_documents`, `case_stages`, `judgments`, `pending_submissions`, `routing_audit_log`, `audit_logs`, `health_indicators`, `app_settings`, `pending_cases`, `pending_judgments`, `rate_limits`, the five `scorecard_*` tables, and `cases` and `countries` (both created outside the migrations).
- **RLS state known only in production**: `notifications`, `notification_queue`, `moderators`, `metrics`, `reports`, `services`, `transfer_logs`, `comments`, `resources` and the discussions table. A read-only check is suggested in "Next steps".
- **The browser connection always respects RLS.** It uses the public anon key and the user's JWT; there is no privileged server connection in the app. Only Edge Functions use the service role key (`auth-login`, `auth-signup`, `delete-account`).

## 5. Email, jobs and Edge Functions

- **Email**: Resend, through `supabase/functions/send-email` (and `auth-email-hook` for auth emails, which its own comment says is not yet wired up). All application emails are sent from the browser, one call per recipient (`src/lib/email.ts`). Triggers: case, judgment and rapid-response submissions (to moderators and the submitter), moderation decisions, and moderator or admin grants.
- **Scheduler**: **pg_cron exists**. `purge-rate-limits` runs every five minutes (`20260903071500:89`). `process-notification-queue` runs every minute and copies `notification_queue` rows into `notifications`; it is defined outside the migrations and only adjusted by `20260901120000`. **Neither job sends email.** pg_net is not used. Vercel has no crons. A GitHub Actions workflow checks for migration drift daily, if enabled.
- **Edge Functions**: `auth-login`, `auth-signup`, `delete-account` (anonymises the account; service role), `send-email` and `auth-email-hook`, plus shared helpers (`_shared/cors.ts`, `rateLimit.ts`, `sentry.ts`, `fetchWithTimeout.ts`). `supabase/SECURITY_NOTES.md` lists five more functions said to be deployed but not in the repository.

## 6. Charts

- **Libraries**: recharts for all analytics charts, `@tremor/react` for layout (`Card`, `TabGroup`, `Title`), `@visx/geo` for the Africa map, and `cobe` for globes. The scorecard's charts are hand-built divs and SVG. There is a small shared kit: `src/components/charts/` (`ChartCard`, `RankedBarChart`, formatters), `src/lib/chartColors.ts` and `docs/CHART_DESIGN_SYSTEM.md`.
- **Every chart is hard-coded to one dataset.** Each analytics component (`src/components/AnalyticsPage.tsx` children) runs its own query, adds up rows **in the browser**, and draws its own chart. No SQL view or RPC feeds any chart.
- **Filters**: a few per-component period and country filters. Region comes only from `countries.region`. There are **no districts and no sex or age dimensions**, and no targets or baselines anywhere.

## 7. Export and bulk import

- **Export**: PDF only in `ReportGenerationSystem.tsx` (jspdf + autotable). CSV through `src/lib/csv.ts`, which guards against formula injection and adds a byte-order mark. The scorecard exports CSV and JSON. **No `.xlsx` library**; "Excel" means CSV.
- **Bulk import**: CSV only (papaparse), in `BulkCaseUpload.tsx` and `BulkRapidResponseUpload.tsx`. Each has a typed column definition and row validator in `src/lib/validation/` with tests, a 200-row limit and a rate limit. Rows are **inserted one at a time from the browser**; there is no transaction and no server-side import.

## 8. Risks

Ordered by severity. "Fixed" means fixed in the hotfix PR.

1. **Admin self-escalation (fixed).** The trigger protecting role flags never fired because it ran as `SECURITY DEFINER`; any user could set `is_admin`. `is_scorecard_editor` was not protected at all. Reproduced in `src/test/db/profilePrivilegeLock.test.ts`.
2. **Open email relay (fixed).** `send-email` sent any HTML to any address.
3. **Schema drift.** Tables, policies and functions exist only in production (section 2), so the repository is not a complete record and a fresh rebuild fails. Every later migration must be written against the live state, and tests run against stubs.
4. **`audit_logs` is editable.** Moderators can update and delete it (`20251126110807:146-158`), it only allows `update` and `delete` actions, and only three admin functions write to it. It cannot serve as evidence.
5. **Guessable case documents.** Private `case-documents` paths carry no case or owner identifier, so any signed-in user who guesses a filename can read it (`20260929151818:14-23`). Links stored in records are signed URLs that expire after an hour.
6. **Organisation identity is free text.** It is user-editable and inconsistently spelled across the constants, the old SQL allow-list and `cases.partner`. Any organisation-scoped access built on it would be unreliable.
7. **Roles come from email lists hard-coded in the database.** Adding a moderator needs either a migration or an admin action, and the lists are easy to let drift.
8. **Client-only checks remain in places.** Most pages trust RLS, but some UI paths still filter or gate in the browser. Where the database rule is broader, the UI is the only barrier. Example: `case_documents` allows every signed-in user to read every row (`USING (true)`), capped only for partner moderators.
9. **Imports are not transactional.** A failed row leaves earlier rows inserted.
10. **Tests cannot cover the legacy schema.** No database test ran in CI before the hotfix. The new PGlite tests (`src/test/db/`) prove new migrations against stubs, not the full live schema. Deno tests are not run in CI.
11. **Unused or dead infrastructure.** The `notifications` table is filled but never shown. `validateFileType` and `validateFileSize` in `src/lib/sanitize.ts` are unused. `routePrefetch.ts` lists are out of date.
12. **Git hygiene.** The local `origin/HEAD` points at a `main` branch that doesn't exist, and work happens on `master` (CI triggers on `master`). Local `master` tracks `origin/fix/security-and-stabilization`.

What would block the plan: nothing outright. Items 3, 4 and 6 shape it: work against the live state, build a new append-only audit log, and introduce an organisations table before any organisation-scoped rule.

## 9. Recommendations for Phase 1

| Phase 1 item | Recommendation | Why |
|---|---|---|
| 1.1 Schema layout | **Build**, with prefixes | Keeps the API unchanged: `core_*`, `ssc_*` and `reporting_*` tables in `public`. Identifiable survivor data goes in a separate `ssc_private` schema that the API never exposes. Leave RePropulse tables where they are; moving them is a risky, low-value change. |
| 1.2 Per-module permissions | **Extend** | Add `core_modules` and `core_user_module_roles` alongside the existing flags, backfilled so everyone keeps exactly their current access, and kept in step by triggers. The "server-side helper" becomes a SQL function used in RLS and RPCs. |
| 1.3 Database isolation | **Extend** | RLS is already the enforcement layer and the browser connection is never privileged, so no query-layer guard is needed. Enable RLS on every new table, and add tests on a real Postgres engine (PGlite, from the hotfix). |
| 1.4 Audit log | **Build new; lock the old** | `audit_logs` is editable and too narrow. Add an append-only `core_audit_log` written by triggers and checked functions; propose removing the moderator update and delete policies from `audit_logs`. |
| 1.5 File uploads | **Build on existing Storage** | Buckets and size limits exist, but there is no files table, and paths are guessable. Add `core_files`, per-module private buckets with policies that check the files table, short signed URLs, and a reusable component. |
| 1.6 Scheduler and notifications | **Extend pg_cron; build notifications** | pg_cron is already installed and used. Add pg_net calls to a protected `scheduler` Edge Function, a new `core_notifications` table shown under the bell, and a delivery log so jobs never send twice. Leave the old `notifications` table untouched. |
| 1.7 Indicator engine | **Build** | Nothing generic exists. Definitions and targets go in tables; calculations go in tested TypeScript run in an Edge Function, so roles limited to aggregates never receive row-level data. |
| Export | **Extend** | Keep jspdf for PDF and `src/lib/csv.ts` for CSV. Add `exceljs` for real `.xlsx`. |
| Import | **Reuse** | Reuse the validated CSV import pattern (`src/lib/validation/bulk*.ts`). Move SSC imports to one transactional RPC instead of row-by-row inserts. |

## 10. Next steps outside the code

- In the SQL Editor, run read-only checks for objects missing from the repository: whether RLS is on for the tables in section 4, the definitions of "Users can read approved or own cases" and `process_notification_queue`, and the `notifications` table's columns. Then add them as migrations, so the history becomes complete.
- Apply the hotfix migrations and run the role-flag check in its PR description.
