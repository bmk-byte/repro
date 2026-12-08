# Sawa Sawa Champions module

Sawa Sawa Champions (SSC) tracks the community paralegal programme: training and certification, survivor cases and referrals, community engagement, sustainability, coordination, and the 16 MEAL indicators. It lives at `/sawasawa` in the same app as RePropulse and the Scorecard. It uses the Phase 1 core platform: module roles, audit log, files, notifications, scheduler and indicator engine. See [core-platform.md](core-platform.md).

## Where things are

| Part | Location |
|---|---|
| Database | `supabase/migrations/20261208090000` to `20261208090400` (`ssc_*` tables in `public`, survivor identity in the non-exposed `ssc_private` schema) |
| Survivor identity function | `supabase/functions/ssc-survivor/` and `_shared/ssc/{survivor,fieldCrypto}.ts` |
| Scheduled jobs | `_shared/ssc/jobs.ts`, run by `supabase/functions/scheduler` |
| Indicators | `_shared/indicators/sawasawa.ts` (sources) and `ssc_indicator_rows` (SQL) |
| Screens | `src/sawasawa/` (`SawaSawaApp.tsx` routes everything under `/sawasawa/*`) |
| Strings | `src/i18n/locales/sawasawa.<language>.json`, namespace `sawasawa`; languages in `src/sawasawa/languages.ts` |
| Installable app | `public/sawasawa.webmanifest`, `public/sawasawa-sw.js`, `src/sawasawa/pwa.ts` |
| Offline entry | `src/sawasawa/offline/` (queue, IndexedDB store, senders); conflicts in `core_sync_conflicts` (`20261209090000`) |
| Security review | [security/sawasawa-review.md](security/sawasawa-review.md) |
| Tests | `src/test/db/ssc/*` (database, on PGlite), `src/test/ssc*.test.ts` (logic) |

## Roles

Roles are `core_user_module_roles` rows with module `sawasawa`. Admins grant them on Admin → Module roles. Partner supervisors also grant `ssc` by approving a join request. Every rule is enforced in the database (RLS and SECURITY DEFINER functions). `src/sawasawa/access.ts` only decides which screens to show.

| Role | Scope | Can |
|---|---|---|
| `ssc` | one organisation | Record and update **their own** cases, referrals, sessions, meetings and surveys. See their survivors' identity. |
| `partner_supervisor` | one organisation | Everything an SSC can, for every case in the organisation. Approve join requests. Submit implementation plans. See survivor identity for the organisation. |
| `coordinator` | all | Read every case (pseudonyms only, no editing). Run trainings and certification, including overrides. Approve or return plans. Change settings. Import champions. |
| `programme_officer` | all | Leadership trainings, coordination meetings, entities and partnerships. |
| `me_officer` | all | Indicators, targets, baselines, exports and the activity log. No case records. |
| `viewer` | all | Dashboards only. Numbers under 5 are hidden. |

`ssc` and `partner_supervisor` without an organisation count for nothing. `src/test/db/ssc/roleMatrix.test.ts` proves the whole matrix.

Anyone signed in can open `/sawasawa`. People without a role see only the join request page.

## Survivor identity

Survivor names and contacts are the most sensitive data in the system. How they are handled:

- **The `ssc_private` schema** holds them. It is not in the API's exposed schemas, and `anon` and `authenticated` have no grants on it. `ssc_cases` only ever holds the pseudonym (`SV-…`).
- **Fields are encrypted** with AES-GCM in the `ssc-survivor` Edge Function before they reach the database. The key `SSC_FIELD_KEY` is a function secret, never stored in the database, and the pseudonym is bound to each ciphertext.
- **Every request is authorised as the caller first.** The function checks `ssc_authorise_survivor_create` and `ssc_authorise_survivor_read` with the caller's own session. Only after that does it use the service role to store or load.
- **Only two people can read a survivor's details:** the handling SSC, and the partner supervisor of the case's organisation. Coordinators, M&E, viewers and admins cannot.
- **Every read writes a `view` entry to the audit log.** The audit log never contains the name or contact.
- **Nothing is cached:** responses carry `Cache-Control: no-store`. The case form never saves the name or contact in its draft on the phone. The revealed details hide again after two minutes.
- **No other code can reach this data.** `src/test/moduleIsolation.test.ts` fails if code outside the module names `ssc_private` or the function.
- **Bulk reading is limited.** Each user may read 60 survivor records and create 30 per hour (`SURVIVOR_LIMITS` in `_shared/ssc/survivor.ts`); beyond that the function answers 429.
- **The key can be rotated.** After setting a new key, a platform admin opens `/sawasawa/key-rotation` and re-encrypts every record still on the old key; only then is the old key removed. See [security/sawasawa-review.md](security/sawasawa-review.md#rotating-ssc_field_key).

### One-time setup

1. **Make a 32-byte key:**
   ```
   openssl rand -base64 32
   ```
   Keep a copy in the organisation's password manager. **If the key is lost, the stored names and contacts cannot be recovered.**
2. **Give it to the function:**
   ```
   npx --yes supabase@2 secrets set SSC_FIELD_KEY=<key> --project-ref zvaurxgtttrgyvjzoedc
   ```
3. **Deploy the function** (JWT verification stays on):
   ```
   npx --yes supabase@2 functions deploy ssc-survivor --project-ref zvaurxgtttrgyvjzoedc --use-api
   ```

Until the key is set, the function refuses every call with 503. **No case can be recorded until then,** because every case needs a pseudonym from this function.

## The 48-hour clock

- **It starts at `identified_at`,** which the SSC enters by hand.
- **Late entries need a reason.** A case entered more than `sawasawa.backdate_grace_hours` (default 24) after identification must say why.
- **A counted first response stops the clock.** The counted types are set in `sawasawa.rr_stop_types`; all three count by default (open question).
- **The `ssc-rapid-response` job runs every 15 minutes:**

| Hours with no response | Who is notified | Notification |
|---|---|---|
| 24 | The handling SSC | `sawasawa.case_rr_24h` |
| 36 | The SSC and the organisation's supervisors | `sawasawa.case_rr_36h` |
| 48 | The same people; the job also sets `rr_breached_at` | `sawasawa.case_rr_breached` |

- **Each alert goes out once, however often the job runs.** Its dedupe key is `case:<id>:rr24|rr36|rr48`.
- **Messages name the case number only,** never the survivor.

## Retention

The nightly `ssc-retention` job decides who is active. A champion is active if they logged a case, session or meeting within `sawasawa.retention_window_days` (default 90). The job updates `ssc_champions.active` and `last_activity_at`, which feed indicator SSC-O4-6.

## Scheduling the jobs

Do the one-time scheduler setup in [scheduler.md](scheduler.md) first. Then run this in the SQL Editor:

```sql
select cron.schedule('ssc-rapid-response', '*/15 * * * *', $$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'project_url') || '/functions/v1/scheduler',
    headers := jsonb_build_object('Content-Type', 'application/json',
      'x-scheduler-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'scheduler_secret')),
    body := '{"job":"ssc-rapid-response"}')
$$);

select cron.schedule('ssc-retention', '15 0 * * *', $$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'project_url') || '/functions/v1/scheduler',
    headers := jsonb_build_object('Content-Type', 'application/json',
      'x-scheduler-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'scheduler_secret')),
    body := '{"job":"ssc-retention"}')
$$);
```

`ssc-retention` runs at 00:15 UTC, which is 03:15 in Kampala.

## Indicators

There are 16 indicators, SSC-O1-1 to SSC-O4-6, seeded in `20261208090400_ssc_indicators.sql`:

- **Owner and targets are empty** until the programme sets them (open questions).
- **Calculation happens on the server.** The `indicators` function reads minimal, non-identifying rows through `ssc_indicator_rows`, which only the service role may call. It then aggregates them in `_shared/indicators/sawasawa.ts`.

What each role's scope covers:

| Role | Organisations | Numbers |
|---|---|---|
| coordinator, programme officer, M&E officer | all | exact |
| partner supervisor | their own | exact |
| SSC | their own | under 5 hidden |
| viewer | all | under 5 hidden |

For percentages and averages, the rule is applied to the denominator. `src/test/db/ssc/indicators.test.ts` has one end-to-end test per indicator, each with hand-counted values.

## Exports

Exports → monthly report, quarterly pack (adds the quarterly indicators) or annual report (all 16), as PDF or Excel:

- **Only indicator totals are exported,** never rows.
- **Each download is written to the audit log first.** If that write fails, no file is produced.
- **The training cycle page exports attendance and certificates.** Certificates carry a code that anyone can check at `/sawasawa/verify/<code>`, which shows only the name, the training and whether the certificate is valid.

## Field use

The module is installable on a phone:

- **The manifest and service worker** are scoped to `/sawasawa`.
- **What the service worker caches:** it serves the app shell when there is no signal, and caches built assets.
- **What it never touches:** Supabase requests. No case data is ever cached by it.
- **Form drafts survive a dropped connection,** except survivor name and contact. The app warns before you leave a page with unsaved entries.
- **The service worker is hand-written** (about 50 lines in `public/sawasawa-sw.js`), not `vite-plugin-pwa` as first planned. This keeps it scoped to `/sawasawa` and adds no new dependency.

## Offline entry

Some field forms work with no connection. They are saved on the phone and sent automatically when the connection returns.

| Works offline | Needs a connection |
|---|---|
| Dialogue sessions with a headcount | Dialogue sessions with a list of names |
| Coordination meetings (minutes are attached once the meeting has been sent) | Cases, case events, referrals |
| Awareness surveys | Survivor name and contact |
| Training attendance and assessment scores (on a training page already open) | Everything else |

**How it works:**

- **One path.** A form first tries to send. Only if the network fails is the entry kept on the phone (IndexedDB, `src/sawasawa/offline/`).
- **Safe to resend.** Each entry gets its id on the phone, so a resend after a lost answer is recognised as already sent.
- **Retries.** Waiting entries are retried when the phone comes back online, every 30 seconds while any wait, and with growing pauses (5 s up to 30 min) after each failure.
- **Refusals are kept.** If the server refuses an entry (for example the user lost their role), it stays on the phone, marked for attention. Nothing is dropped silently. The user can retry or discard it from the status bar under the menu.
- **Phone time is kept.** Sessions, meetings and surveys sent from the queue store `device_recorded_at`, the time they were saved on the phone.
- **Conflicts: last writer wins, and is flagged.** Two cases are flagged in `core_sync_conflicts`. The first is attendance or a score that someone else changed after the phone loaded it. The second is a session or meeting on the same date and district as an existing one (a possible duplicate). Partner supervisors (their organisation) and coordinators review them under **Offline entries** and mark each one checked. The flag holds record ids and field names only.
- **What is stored on the phone.** Queued entries are plain IndexedDB data in the browser profile. That is why the queue accepts only the kinds above, and refuses any field named like a survivor, contact, phone, email or full name (`assertQueueable`). Free-text notes and action points can still be typed in; field staff should not put names there.
- **Opening the app offline.** This should work if Sawa Sawa was opened online on that phone before. It is not yet checked on a real phone; it is a manual test step in the Phase 3 PR. It also depends on the sign-in still being held on the phone. The app shell and the offline forms are cached by the service worker. The last copy of the user's roles, the organisation and district lists, dialogue guides, entities, providers and champion names is kept too. Those copies are deleted on sign-out. Unsent entries are kept, and only that user can send them.

## Languages

English is the source and the fallback. French is complete. Luganda, Chichewa and Shona are listed as planned in `src/sawasawa/languages.ts`. To add one, add `src/i18n/locales/sawasawa.<code>.json` (a partial file is fine, because missing strings show in English). `src/test/sscI18n.test.ts` checks every language file's keys and `{{placeholders}}` against English. It also checks that every key the screens use exists. Making a language selectable in the menu is a separate, app-wide step (`src/lib/languagePreference.ts`).

### Country readiness

Places come from `core_districts`, which has a country, and organisations have a country too. Reports and the cross-module report group by both, so a second country needs no schema change. Two Uganda-specific defaults remain, by design for the pilot:

- **Reporting currency.** It is UGX: `ssc_resource_mobilisations.amount_ugx` and indicator SSC-O4-5. A second country needs a decision on the reporting currency. Renaming the column would break existing data, so a new column would be added instead.
- **Workplan phases.** These are `uganda` and `scale_up`.

The phone-number default for SMS is Uganda (+256); `normaliseMsisdn` takes another country code.

## SMS

Notifications can go by SMS through `_shared/sms.ts`. **It is off.** It needs the `SMS_PROVIDER` function secret, and a notification type that lists `sms` in `core_notification_types.channels`; none does today. See [scheduler.md](scheduler.md#sms). The numbers come from `profiles.phone_number`. Users with no usable number are skipped, and messages carry the case number only, as by email.
