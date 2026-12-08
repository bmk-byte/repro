# Core platform

The shared capabilities every module uses. They are all prefixed `core_`, and the database enforces every rule: the browser only decides what to show.

See also [schema-layout.md](schema-layout.md) and [scheduler.md](scheduler.md).

## Module roles

| Piece | Where |
|---|---|
| Modules and their roles | `core_modules`, `core_module_role_catalog` |
| Who holds what | `core_user_module_roles`: user, module, organisation (empty means all), role, source, revoked_at |
| The check | `core_has_module_role(module, roles[], organisation default null)`. Use it in every policy and function of a new module |
| A caller's reach | `core_module_scope(module, roles[])` returns `{all, organisation_ids}` |
| Grant and revoke | `core_grant_module_role`, `core_revoke_module_role`. Admins only, audited. **Admin → Module roles** in the app |
| Browser | `useModuleRoles(userId)` in `src/core/access/`. For showing and hiding only |

**RePropulse and the Scorecard keep their existing flags** (`is_moderator`, `is_admin`, `is_scorecard_editor`). A trigger copies them into module roles whenever they change, and the existing RLS still reads the flags.

`src/test/db/coreModuleRoles.test.ts` checks that every old check gives the same answer as the new one for every kind of user. Moving the legacy RLS onto module roles is a later, separate change.

**Organisation-scoped roles** (today only `partner_moderator`) with no organisation reach nothing, never everything.

## Audit log

- **Append-only.** `core_audit_log` cannot be updated or deleted by anyone, the table owner included, because a trigger raises. Only admins can read it, in **Admin → Audit log**.
- **Writes come from two places:**
  - the row trigger `core_audit_row_change('<module>')`, which records the changed fields and redacts the columns listed in `core_redacted_columns`;
  - `core_write_audit(…)`, for the service role, and `core_log_export(…)`, for exports from the browser.
- **IP address and user agent** are taken from the request headers when they are present.
- **The old `audit_logs` table is untouched.**

## Files

`<FileAttachments module entityType entityId organisationId />` in `src/core/files/` adds attachments to any record.

| Rule | Enforced by |
|---|---|
| Private bucket per module: `repropulse-files`, `scorecard-files`, `ssc-files` | Bucket settings |
| PDF, JPEG, PNG, WebP, .docx and .xlsx only; 10 MB maximum | Bucket settings and the `core_files` insert policy (`core_settings`) |
| Path is `<org>/<entity type>/<entity id>/<random uuid>.<ext>` | Insert policy and CHECK constraints |
| Only the uploader writes the object, once, while the row is pending | `storage.objects` insert policy |
| Who may see a record's files | `core_file_access(module, org, entity type, entity id)`. Defaults: RePropulse staff roles, Scorecard editors, and nothing for Sawa Sawa until Phase 2 defines it. Uploaders always see their own files |
| Downloads | 60-second signed links, created on click. Storage only signs objects the user can read |

**Files cannot be deleted from the app**, because they may be evidence.

## Notifications

- **`notify(ports, { type, recipients, title, body, link, dedupeKey })`** lives in `supabase/functions/_shared/notify.ts`.
- **Channels come from the type.** `core_notification_types.channels` lists them: `in_app`, `email` (Resend, using the shared escaped template) and `sms`. SMS stays off until a provider is chosen.
- **Never sent twice.** Each (dedupe key, user, channel) is claimed in `core_notification_deliveries` before sending, and a claimed slot is never sent again.
- **In-app notifications** go to `core_notifications`. Users read and mark read only their own, and the inbox icon in the top bar updates live.
- **No survivor-identifying details in titles or bodies**, because they are stored and may be emailed.

## Indicator engine

| Piece | Where |
|---|---|
| Definitions, targets, baselines | `core_indicators`, `core_indicator_targets`, `core_indicator_baselines`. Targets and baselines are audited |
| Calculation | Edge Function `indicators` → `_shared/indicators/engine.ts` (validation, scope, small-number suppression) → source function in `_shared/indicators/registry.ts` |
| Charts | `src/core/indicators/components/`: `KpiTile`, `TimeSeries`, `DisaggregationBar`, `TargetsVsActuals` |
| Export | `src/core/export/indicatorExport.ts`: PDF (jspdf) and Excel (exceljs, loaded on demand). Every export is logged first |
| Demo | `REPRO-DEMO-1`, approved cases per month, under **Library → Indicators** |

**Only totals leave the server.**

- Callers without a full-access role in the module see counts of 1–4 hidden, shown as "<5".
- If exactly one cell is hidden, the next smallest is hidden too, so the hidden value can't be worked out by subtraction.
- **True zeros stay visible.**
- The charts and the exports render the same response, so they always agree.

**Adding an indicator:**

1. Insert a `core_indicators` row with a new `source_key`.
2. Add the source function to `REGISTRY`.
3. Add a fixture test in `src/test/indicators.test.ts`.

## Cross-module reporting

**Admin → Cross-module report** shows monthly counts per module, country and district (`20261209090100_reporting_views.sql`). It covers approved RePropulse cases, published scorecards, and Sawa Sawa cases identified, dialogue sessions and participants. It has a CSV download.

- **Counts only.** The views `reporting_repropulse_monthly`, `reporting_scorecard_monthly` and `reporting_sawasawa_monthly`, stacked in `reporting_monthly_activity`, return no rows, names or free text.
- **One way in.** No client role can select from the views. `reporting_module_activity(from, to, modules)` is the only reader. Each call is written to the audit log as a `view`, with the period and the modules.
- **Each caller sees only modules they belong to.** Admins see all. RePropulse and the Scorecard are shown to anyone with a role in them, since those records are published. Sawa Sawa is shown only to coordinators, M&E officers, programme officers and viewers not limited to one organisation.
- **Small numbers are hidden.** A Sawa Sawa case count of 1 to 4 is returned empty, as `suppressed`, for everyone.
- **Adding a module** means adding a `reporting_<module>_monthly` view with the same columns, adding it to the union, and deciding its rule in `reporting_allowed_modules()`.

## Offline sync conflicts

`core_sync_conflicts` records entries sent from a phone's offline queue that overwrote a newer value or look like duplicates. The queue itself lives in the module; see [sawasawa.md](sawasawa.md#offline-entry).

- **Writing.** `core_flag_sync_conflict()` is the only way to add a row; the caller needs a role in that module and organisation.
- **Resolving.** `core_resolve_sync_conflict()`.
- **Who can read.** The author, admins, and the module's reviewers: in Sawa Sawa, coordinators and the organisation's partner supervisors.

## Tests

- `npm test` runs everything, including the database tests on PGlite, real Postgres in memory (see [TESTING_STRATEGY.md](TESTING_STRATEGY.md)).
- The Edge Function logic is pure TypeScript tested by Vitest. The `index.ts` files are thin wiring.
