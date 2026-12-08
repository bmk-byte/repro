# Phase 3: Hardening (offline entry, cross-module reporting, SMS, languages, security review)

Base: `feat/phase-2-sawasawa`. The stack below it is: `feat/phase-1-core-platform`, `docs/phase-0-architecture-audit`, `hotfix/roles-email-hardening`, then `master`. Review and merge in that order.

## Summary

- **Offline entry for field forms.** Dialogue sessions (headcount), coordination meetings, awareness surveys, and training attendance and scores can be saved with no connection. They are sent automatically when the connection returns.
  - Each entry gets its id on the phone, so resending is safe.
  - Network failures are retried with growing pauses.
  - Refusals are kept and shown, never dropped.
  - Last writer wins. When a queued value overwrote someone else's newer change, or looks like a duplicate, it is flagged for supervisors and coordinators under **Offline entries**.
  - **Cases, survivor details and lists of names are never stored on the phone;** those still need a connection.
- **Cross-module report** (Admin → Cross-module report): monthly counts per module, country and district, with a CSV download.
  - It reads `reporting_*` views through one role-checked function.
  - Callers see only modules they hold a role in.
  - Sawa Sawa case counts of 1 to 4 are hidden.
  - Every run is audited.
- **SMS adapter** behind `notify()`, with Africa's Talking as the first provider. **It is off:** it needs a provider secret, and a notification type that lists `sms` (none does).
- **Language readiness:**
  - Sawa Sawa loads any `sawasawa.<language>.json` it finds, so Luganda, Chichewa and Shona can be added as files.
  - A new test checks every language file against English.
  - It also checks that every key the screens use exists.
- **Country readiness:** reviewed. Places and reports already carry country. The two Uganda defaults left (UGX reporting currency, workplan phase names) are documented.
- **Security:**
  - Survivor reads and creates are limited per user per hour.
  - Champion import is rate-limited.
  - `SSC_FIELD_KEY` can be rotated: a current key plus a previous key, kept only for reading older records.
  - **Bulk re-encryption tool** (`/sawasawa/key-rotation`, platform admins only). After a rotation it rewrites every survivor record still on the old key, in audited batches, so the old key can then be retired.
  - **Fix: survivor creation would have broken after a rotation.** Phase 2's database checks accepted only `v1:` ciphertexts. Migration 4 accepts any key version.
  - A written security review with a Data Protection and Privacy Act 2019 mapping: [docs/security/sawasawa-review.md](../security/sawasawa-review.md).
- **Test fix.** One Phase 2 indicator test (SSC-O2-5) failed after 12:00 UTC, because it compared a time-of-day value with a whole number. The indicator was right; the test now checks the correct range.

## What existing users will notice

- **RePropulse and Scorecard users:** nothing. No page, URL, permission or data changes.
- **Admins:** a new **Cross-module report** item in the Admin menu.
- **Sawa Sawa field staff:**
  - Field forms keep working when the signal drops.
  - A status line under the menu shows entries waiting to be sent.
  - Named attendee lists still need a connection, and the form says so.
- **Sawa Sawa supervisors and coordinators:** a new **Offline entries** page listing conflicts to check.
- **On sign-out:** the app now also forgets its cached role list and the Sawa Sawa offline copies of reference lists.

## Migrations (apply in this order, after all Phase 2 migrations)

| # | File | What it does | Touches existing data? |
|---|---|---|---|
| 1 | `20261209090000_core_sync_conflicts.sql` | New nullable `device_recorded_at` on `ssc_sessions`, `ssc_meetings`, `ssc_surveys`. New `core_sync_conflicts` table, plus functions to flag, resolve and check reviewers | No. New columns are nullable with no default |
| 2 | `20261209090100_reporting_views.sql` | Four `reporting_*` aggregate views (no client may select them), plus `reporting_module_activity()` and `reporting_allowed_modules()` | No. Reads `cases` (approved only), `scorecard_submissions` (published only) and Sawa Sawa tables |
| 3 | `20261209090200_ssc_rate_limit_keys.sql` | Adds `ssc-champion-import:<user>` to `check_rate_limit`'s allow-list | **Replaces an existing live function** (`check_rate_limit`). The body is copied unchanged from `20261120120000`, plus one key. A test checks every existing key still works and other keys are still refused |

| 4 | `20261209090300_ssc_survivor_rekey.sql` | Widens the two CHECK constraints on `ssc_private.survivors` from `v1:` only to any `v<number>:`. Adds `ssc_authorise_rekey` and `ssc_record_rekey` (callable by platform admins, audited), plus `ssc_rekey_fetch`, `ssc_rekey_survivor` and `ssc_survivor_key_versions` (service role only) | Replaces two constraints with **looser** ones: every existing row still passes, which a test checks. No data is changed. Records are rewritten only when an admin runs the tool, and then only their ciphertext |

Every migration is additive; no table, column or route is dropped or renamed. Each file's header lists its rollback.

## Deploy order

1. **Apply the earlier PRs first:** everything listed in each earlier PR's description.
2. **Apply migrations 1 to 4** above, in order.
3. **Redeploy two functions:**
   ```
   npx --yes supabase@2 functions deploy ssc-survivor --project-ref zvaurxgtttrgyvjzoedc --use-api
   npx --yes supabase@2 functions deploy scheduler --no-verify-jwt --project-ref zvaurxgtttrgyvjzoedc --use-api
   ```
   `ssc-survivor` gains the rate limit, key-ring support and the `rekey` action. The `rekey` action needs migration 4, so apply it first. With only `SSC_FIELD_KEY` set, it behaves exactly as before. `scheduler` gains the SMS adapter, which stays off.
4. **Deploy the front end** (Vercel, as usual).
5. **Nothing else is required.** SMS and key rotation are opt-in later: see [docs/scheduler.md → SMS](../scheduler.md#sms) and [the security review](../security/sawasawa-review.md#rotating-ssc_field_key).

## Risk to existing data

- **`check_rate_limit`** is the only existing live object changed. It guards password reset, `send-email`, report export and the RePropulse bulk uploads. The new body is a copy with one more allowed key, and `src/test/db/ssc/hardening.test.ts` exercises each old key. If anything goes wrong, rollback is re-running the function from `20261120120000_restrict_rate_limit_keys.sql`.
- **The reporting views** read the live `cases` and `scorecard_submissions` tables, which predate the migrations. The test database copies only the columns they use: `country_id`, `created_at`, `moderation_status`, `status` and `submitted_at`. If a column is named differently in production, migration 2 fails when applied and changes nothing; the error names the column.
- **Front end:** `useModuleRoles` (used by every module) now keeps the last role list in `localStorage` and uses it only when the network is down. Online behaviour is unchanged. The cache is cleared on sign-out.

## Tests

- **Full suite:** 376 pass (41 files). That is 50 more than Phase 2.
- **Type errors:** 38, the existing count.
- **Lint:** no new problems on changed lines.
- **Production build:** passes.

| New or changed test file | What it proves |
|---|---|
| `src/test/db/ssc/hardening.test.ts` (12) | Offline ids are idempotent and keep device time. Conflicts: only field staff of that organisation can flag them; nobody can write them directly; only the author, the organisation's supervisor, coordinators and admins see them; reviewers resolve them, with an audit entry. Reporting: hand-counted values; small counts hidden for everyone; modules without a role never returned; SSCs, supervisors and organisation-limited viewers kept out of Sawa Sawa; views unreadable directly; every run audited; period checked. Rate-limit keys: the new key is own-user only and counted; every old key still works |
| `src/test/sscOffline.test.ts` (9) | Cases, survivor fields and name lists are refused by the queue. Entries go oldest first, per user. Network failure: kept and retried with growing pauses. Refusal: kept and marked. Conflicts flagged, and a failed flag never resends. The last-writer-wins conflict rule |
| `src/test/sms.test.ts` (14) | Phone number normalisation; message length cap. SMS stays off unless configured, and a half-set configuration is refused. The Africa's Talking request and its error handling. Through `notify()`: skipped while off, sent once per dedupe key, skipped for users with no number |
| `src/test/sscI18n.test.ts` (5) | French has exactly English's keys. Every language file uses only known keys, with the same placeholders and nothing empty. Every key used by a Sawa Sawa screen exists |
| `src/test/sscSurvivor.test.ts` (+6) | Rate limit stops a caller before any check or decryption. Key rotation: old records readable, new ones on the new key; muddled configuration refused. Re-encryption: old-key fields rewritten and readable with the new key alone; no plaintext in the response; unreadable and concurrently changed records counted, not fatal; refused before any record is read when the caller isn't allowed |
| `src/test/db/ssc/rekey.test.ts` (4) | Any key version accepted, other values still refused. Only platform admins can start or record a run, and both are audited. Fetch, swap and version counts are service role only (admins included are refused). A swap succeeds only if the record is unchanged since it was read, and never adds or removes a contact |
| `src/test/db/ssc/indicators.test.ts` | SSC-O2-5 no longer depends on the time of day |

## Manual test steps (after deploy, on the Vercel preview)

1. **Existing users are unaffected.** Sign in as an existing moderator and as a scorecard editor. RePropulse and the Scorecard look and behave as before. Request a password reset and run a report export: both still work (`check_rate_limit`).
2. **Offline session.** As an SSC on a phone, open Sawa Sawa online once, then open Engagement → New session.
   1. Turn on airplane mode and record a headcount session.
   2. The toast says it was saved on the phone, and the status line shows "1 entry … waiting".
   3. Turn airplane mode off. Within about 30 seconds the line disappears, and the session appears in the list.
3. **Named lists need a connection.** Offline, switch the session to named attendees. The form says a list of names needs a connection, and saving is refused with that message.
4. **Possible duplicate.** Offline, record a second session for the same date and district, then reconnect. As that organisation's supervisor, open **Offline entries**: it lists a "Possible duplicate". Mark it checked; it disappears.
5. **Overwritten value.**
   1. As a coordinator, open a training cycle on two devices, for a participant with no score yet.
   2. On device B (online), enter a score of 60.
   3. On device A, which still shows no score, go offline and enter 70.
   4. Reconnect A. The score is 70 (last writer wins), and **Offline entries** shows "Replaced a newer value".
6. **Refused entries are kept.** Queue a survey offline, then (as admin) revoke that SSC's role and reconnect. The entry is shown as needing attention, not lost. **Discard** removes it after a confirmation.
7. **Opening offline.** Close the app, go offline and reopen `/sawasawa` on the phone. It opens with the menu and the offline forms. If it does not, note the phone and browser; this depends on the sign-in still being held.
8. **Cross-module report.**
   1. As admin, open Admin → Cross-module report. All three modules appear for the last 12 months; any Sawa Sawa case count under 5 shows "<5".
   2. Download the CSV.
   3. Check Admin → Audit log for a `view` of `reporting_monthly_activity`.
9. **Survivor rate limit.** Not practical by hand (60 reads per hour). It is covered by the tests. Optionally check the function logs show no `RATE_LIMITER_FAIL_OPEN`.
10. **Champion import.** As coordinator, import the pilot CSV. It still works.
11. **Key rotation page.**
    1. As a non-admin (for example a coordinator), open `/sawasawa/key-rotation`. You are redirected away.
    2. As admin, open it and press **Re-encrypt** *without* rotating the key. It finishes at once: 0 rewritten, 0 remaining. Admin → Audit log shows `ssc_key_rotation` entries with counts only.
    3. A full rotation (new key, run, then retire the old key) is optional on the preview and should follow the security review's steps.

## Brief vs. code: conflicts and the choice made

- **"Offline sync with last-writer-wins" vs. survivor protection.** Queueing every form offline would put case details and names on phones. Choice: only non-identifying field forms queue. Cases, referrals, survivor identity and named lists need a connection. Protection over convenience, as the brief directs.
- **Conflict flags.** Insert-only forms can't overwrite each other, so their only real conflict is a duplicate. They are flagged as "possible duplicate" (same organisation, date and district). Last-writer-wins with an "overwritten" flag applies to attendance and scores, the forms that edit a shared value.
- **Encryption of the offline queue** was not added. The key would have to live in the same browser profile, so it would protect little. The queue instead refuses identifying fields. This is documented in the security review.
- **SMS provider:** none chosen yet. Africa's Talking is implemented as the first adapter because it is common in Uganda; it stays off until the programme decides.
- **Key rotation:** the key ring (current plus previous) and the bulk re-encryption tool are both built. The tool runs inside `ssc-survivor`, so plaintext never leaves the function. It is started from a page by a platform admin, not by a script holding the service key, so every run has a named, audited person behind it.
- **Cross-module report access:** the brief says only "role-checked". Choice: admins see everything; others see only modules they belong to. For Sawa Sawa that means only the roles that already see cross-organisation totals. Small case counts are hidden for everyone.
- **Language picker:** files for new languages are picked up automatically, but the app-wide language menu still lists English and French only. Adding a language to it is an app-wide change, left until a translation exists.

## Open questions

1. **SMS provider** and which alerts should go by SMS. Each SMS costs money and goes to a phone number held in profiles.
2. **Retention period** for closed cases and survivor identity (Data Protection and Privacy Act, s. 18). Nothing is deleted today.
3. **Consent:** add a required consent field (with guardian consent for under-18s) to the case form? Needs the programme's wording.
4. **Correcting or deleting survivor details:** who may do it (we suggest the organisation's supervisor, audited)?
5. **Hosting region** of the Supabase project, and the processing agreements with Supabase, Vercel, Resend and any SMS provider (ss. 19, 21).
6. **Reporting currency** if Sawa Sawa runs outside Uganda (today UGX).
7. **Should the cross-module report** be opened to more than admins (for example programme leads with roles in several modules)? The database already allows it; only the menu item is admin-only.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
