# Schema layout

How the database is organised now that it holds three modules: RePropulse, the Scorecard and Sawa Sawa Champions.

## Prefixes, not schemas

The browser reaches the database through Supabase's API, which only serves schemas listed in the project's "exposed schemas" setting. Moving tables into new schemas would mean changing that setting and every query. So the modules are separated by **table prefix** inside `public`, and only data that must never be reachable from the API gets a real schema of its own.

| Prefix / schema | What lives there | Reachable from the API |
|---|---|---|
| (no prefix) | RePropulse tables as they are today: `cases`, `judgments`, `profiles`, `countries` and the rest | Yes, through RLS |
| `scorecard_*` | The Scorecard | Yes, through RLS |
| `core_*` | Shared platform: organisations, districts, module roles, audit log, files, notifications, scheduler runs, indicators | Yes, through RLS |
| `ssc_*` | Sawa Sawa Champions (Phase 2) | Yes, through RLS keyed on `core_has_module_role('sawasawa', …)` |
| `ssc_private` schema | Survivor identity (Phase 2) | **No.** Not exposed, and no grants to `anon` or `authenticated`. Reached only through the `ssc-survivor` Edge Function |
| `reporting_*` | Cross-module totals (Phase 3) | Only through a role-checked function, and never row-level data |

The existing RePropulse tables stay where they are. Renaming them would break every query and every existing URL for no gain in isolation, because RLS already controls who reads them.

## Rules

1. **No foreign keys between modules.** An `ssc_*` table never references a RePropulse or Scorecard table, and the reverse. Modules share only `core_*` tables (organisations, districts, users).
2. **Every new table has RLS on**, plus explicit `REVOKE … FROM anon, authenticated` and narrow `GRANT`s. A table without policies returns nothing.
3. **Every `ssc_*` table has the audit trigger** `core_audit_row_change('sawasawa')`.
4. **Only `src/sawasawa/` and `supabase/functions/ssc-*` may name `ssc_private`.** `src/test/moduleIsolation.test.ts` enforces this, and it also stops RePropulse and Scorecard code from importing Sawa Sawa code.
5. **Migrations are additive.** No existing table, column or route is dropped or renamed without being flagged in the PR first.

## Organisations

Until now a user's organisation was free text (`profiles.organization`, `cases.partner`). `core_organisations` is the list everything new keys on:

- `profiles.organisation_id` is a nullable column added alongside the free-text one, which stays.
- It was backfilled by matching names and aliases. New sign-ups are matched by a trigger.
- `core_unmatched_organisation_names` lists free-text values that matched nothing, so an admin can add an alias.
- Users cannot change their own `organisation_id`, because it decides what partner moderators can see.
