# Phase 1: shared core platform

Base: `docs/phase-0-architecture-audit`, which is stacked on `hotfix/roles-email-hardening`, which is based on `master`. Review and merge in that order. Sawa Sawa (Phase 2) builds on this branch.

## Summary
This adds the shared capabilities Sawa Sawa Champions needs, built so RePropulse and the Scorecard can use them too:

- **Organisations:** a real `core_organisations` list in place of free text, linked to profiles.
- **Module roles:** per-module, per-organisation roles. They mirror today's flags exactly, so existing access does not change.
- **Audit log:** an append-only log that nobody, admins included, can edit or delete.
- **Files:** attachments on any record. Private bucket per module, type and size limits, and 60-second download links checked against the record's access rules.
- **Notifications:** in-app, email and SMS (off until a provider is chosen). A re-run job never notifies anyone twice.
- **Scheduler:** an Edge Function that pg_cron will call with a shared secret. Every run is logged. No schedule is created yet.
- **Indicator engine:** definitions, targets and baselines in the database, calculated on the server. Small numbers are hidden from aggregate-only roles, and the same output feeds the charts, PDF and Excel.
- **UI:**
  - Admin → Module roles, and Admin → Audit log.
  - Library → Indicators (demo indicator `REPRO-DEMO-1`).
  - A module switcher, shown only to people with more than one module.
  - An inbox icon, shown only once a user has a notification.
  - `/repropulse` and `/repropulse/<tab>` URL aliases.
  - A placeholder at `/sawasawa`, visible only to holders of a Sawa Sawa role, of whom there are none yet.

Details: [docs/core-platform.md](../core-platform.md), [docs/schema-layout.md](../schema-layout.md), [docs/scheduler.md](../scheduler.md).

## What existing users will notice
- **Everyone:** a new **Indicators** entry under Library.
- **Admins:** two new entries under Admin.
- **Nothing else changes.** Pages, URLs, data and permissions are as before.

## Migrations (apply in this order, after the hotfix migrations)

| # | File | What it does | Touches existing data? |
|---|---|---|---|
| 1 | `20261207100000_core_organisations_and_districts.sql` | `core_organisations` (seeded with the 21 known organisations and their aliases); nullable `profiles.organisation_id`, backfilled by name and email domain; a sign-up trigger; the unmatched-names view; `organisation_id` locked against self-edit; empty `core_districts` | **Adds and fills one nullable column on `profiles`.** Replaces `protect_privileged_profile_columns()` with the same logic plus `organisation_id` |
| 2 | `20261207100100_core_audit_log.sql` | `core_audit_log` (append-only), the redaction list, `core_write_audit`, the row-change trigger function | No |
| 3 | `20261207100200_core_module_roles.sql` | Modules, role catalogue, `core_user_module_roles`; backfill from the existing flags; a trigger keeps them in step; grant, revoke, list and export-log functions | Reads `profiles`. Adds a trigger on `profiles` that only writes to the new table |
| 4 | `20261207100300_core_files.sql` | `core_settings`; 3 new private buckets; `core_files`; access functions; 2 policies on `storage.objects`, limited to the new buckets | No. Existing buckets and their policies are untouched |
| 5 | `20261207100400_core_notifications_and_scheduler.sql` | Notification types, `core_notifications`, deliveries with the dedupe key, `core_scheduler_runs`; adds `core_notifications` to Realtime | No. The legacy `notifications` and `notification_queue` tables are untouched |
| 6 | `20261207100500_core_indicators.sql` | Indicators, targets, baselines (audited), `core_module_scope`; seeds `REPRO-DEMO-1` | No |

Every migration is additive. Nothing is dropped or renamed. Each file's header lists its rollback.

## Deploy order
1. Merge and deploy the hotfix (its own PR doc).
2. Apply migrations 1–6 above in the SQL Editor, in order.
3. **Check the organisation match:**
   ```sql
   select * from core_unmatched_organisation_names;
   ```
   Every row is a free-text organisation that matched nothing. Partner moderators among them keep **exactly** their current access, because the legacy flags still drive RePropulse, but they will need an alias before any organisation-scoped feature applies to them (open question 1).
4. **Check that role parity held:**
   ```sql
   select p.email, p.is_moderator, p.is_admin, p.is_scorecard_editor,
          array_agg(r.module || ':' || r.role || coalesce('@' || o.name, '')) as roles
   from profiles p
   left join core_user_module_roles r on r.user_id = p.id and r.revoked_at is null
   left join core_organisations o on o.id = r.organisation_id
   where p.is_moderator or p.is_admin or p.is_scorecard_editor
   group by 1, 2, 3, 4 order by 1;
   ```
5. **Deploy the Edge Functions:**
   ```
   npx --yes supabase@2 functions deploy indicators --project-ref zvaurxgtttrgyvjzoedc --use-api
   ```
   `scheduler` can wait until Phase 2; its one-time setup is in [docs/scheduler.md](../scheduler.md).
6. **Merge this PR.** The frontend tolerates steps 2–5 not having happened yet: module roles and notifications fall back silently, and Indicators shows an error state.

## Risk to existing data
- **Low.**
  - The only write to an existing table is the new nullable `profiles.organisation_id`.
  - The redefined profile-lock trigger keeps every column the hotfix locked and adds `organisation_id`. `src/test/db/profilePrivilegeLock.test.ts` and `coreModuleRoles.test.ts` cover both.
- **The new trigger on `profiles`** runs after insert or update of the role flags, email or organisation, and writes only to `core_user_module_roles`. If it failed, the profile update would fail with it. It is tested across 8 user types, including admin changes through the existing screens.
- **Storage:** the new policies name only the three new buckets.

## New dependency
`exceljs` (MIT) produces real .xlsx files. It is loaded only when someone exports to Excel, as its own 270 kB gzipped chunk, so it adds nothing to page loads.

## Tests
- **Results:** `npm test` gives 232 passing; type errors stay at the baseline of 38; lint finds no new problems on changed lines; `npm run build` passes.
- **New database tests** run on PGlite in `npm test`, with no Docker:
  - `coreModuleRoles.test.ts`: parity of old and new checks for 8 user types, before and after the migration and after admin changes; organisation scoping, including unmatched partners; grant and revoke rules; the audit log is append-only, admin-only and redacts.
  - `coreFiles.test.ts`: buckets are private; partners can't attach to another organisation; plain members can't attach; Sawa Sawa is closed; paths are fixed; type and size are enforced; only the uploader writes; objects are visible only to those allowed; no edits or deletes; uploads are audited.
  - `coreNotifications.test.ts`: users see only their own; mark read only; no browser inserts; no outside links; delivery claims happen once; scheduler runs are admin-only.
  - `coreIndicators.test.ts`: definitions are for module members only; targets and baselines are admin-only and audited; scope never treats an unmatched partner as everyone.
- **Pure logic, tested in Vitest:**
  - `notify.test.ts`: no double sends; failures are isolated; escaping; link rules.
  - `scheduler.test.ts`: secret comparison; unknown jobs; failure recording.
  - `indicators.test.ts`: REPRO-DEMO-1 against a hand-counted fixture; suppression, including the complementary cell; validation; scope.
- **Component and helper tests:** module-role mirror, file path and type checks, target selection, export content.
- **`moduleIsolation.test.ts`:** no code outside `src/sawasawa/` or `supabase/functions/ssc-*` names `ssc_private` or the survivor function, and RePropulse and Scorecard code can't import Sawa Sawa code.

## Manual test steps (after deploy, on the Vercel preview)
1. **As a moderator:** everything works as before. Library → Indicators shows approved cases per month, and the total matches the Cases page for the same period.
2. **As a plain member:** open Indicators. If any month has 1–4 approved cases it shows "<5" with the note. Export PDF and Excel: both files show the same numbers, filters and generation time.
3. **As an admin:**
   - Admin → Audit log shows both exports, with your email.
   - Admin → Module roles lists RePropulse and Scorecard roles read-only, matching the Moderators, Admins and Scorecard editors screens.
   - Grant or revoke a moderator on the existing Moderators screen, and confirm Module roles follows it.
4. **URLs:** visit `/repropulse/cases`. It shows the Cases page, and `/cases` still works. `/sawasawa` shows "page unavailable" to everyone for now.

## Brief vs. code: conflicts and the choice made
1. **The brief asks for separate database schemas per module.** The browser API only serves exposed schemas, so changing that would mean a dashboard change and every query rewritten. I chose table prefixes plus one real, non-exposed schema (`ssc_private`) for survivor identity, which is what needs the strongest isolation. See `docs/schema-layout.md`.
2. **The brief assumes server route guards.** Here the browser talks to the database directly, so the guard is RLS plus `core_has_module_role` in every policy, mirrored in Edge Functions.
3. **Default file access.** "Any role in the module" would have meant every signed-in user, since everyone is a RePropulse member. The default is staff roles plus the uploader, and Sawa Sawa defines its own rules in Phase 2.
4. **Legacy flags stay in charge** of RePropulse and the Scorecard, rather than switching their RLS to module roles now. This is the safer option for existing data. Switching is a follow-up once parity has run in production for a while.

## Open questions
1. **Unmatched organisation names:** should an admin add aliases for the rows in `core_unmatched_organisation_names`, or should those users pick their organisation themselves?
2. **District list:** which source should seed `core_districts` (Uganda's official list, and later Malawi and Zimbabwe)? It is empty for now.
3. **File limits:** is 10 MB and PDF, images, .docx and .xlsx right? Both live in `core_settings` and the bucket settings.
4. **Indicator owners and targets:** who may set targets beyond admins? Phase 2 adds the Sawa Sawa M&E roles.
5. **The old `audit_logs` table** is still editable by moderators. Should it be locked by dropping its update and delete policies? That is a small separate migration, and not done here.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
