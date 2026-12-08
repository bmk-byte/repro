# Sawa Sawa Champions: security review

Written for: Afya na Haki's programme lead, data protection officer and technical reviewers.
Status: review of the code on `feat/phase-3-hardening`, 8 December 2026.
Scope: the Sawa Sawa module and the shared platform pieces it uses. RePropulse and the Scorecard are out of scope, except where they share infrastructure.

Survivor case data is the most sensitive data in the system. Wherever this review had to choose between convenience and protecting that data, it chose protection.

## Summary

| Area | State | Gaps (see [Open items](#open-items)) |
|---|---|---|
| Who can see what | Enforced in the database for all six roles; tested | None found |
| Survivor identity | Encrypted outside the database's reach; two people per case can read it; every read logged | Rotation needs the previous key kept until the re-encryption run finishes |
| Module isolation | Separate tables and policies; no cross-module reads except one aggregate report | None found |
| File links | Sawa Sawa files: 60-second links issued after a permission check | RePropulse still stores 1-hour links (pre-existing) |
| Rate limits | Survivor reads and creates, champion import | Case creation itself is not rate-limited |
| Offline entry | No case or survivor data is ever stored on the phone | Queued notes are plain text on the phone |
| Data protection law | Most controls in place | Retention period, consent record, data-subject requests, hosting location |

## Access control and the tests that prove it

Every rule is in the database: row-level security (RLS) policies and checked SECURITY DEFINER functions. The browser hides screens a role can't use, but nothing depends on that.

| What is proven | Test |
|---|---|
| Each of the six roles can read and write exactly what the brief allows, across two organisations | `src/test/db/ssc/roleMatrix.test.ts` |
| Only the handling SSC and that organisation's supervisor can authorise a survivor read; each read is audited before anything is returned | `src/test/db/ssc/cases.test.ts`, `src/test/sscSurvivor.test.ts` |
| `ssc_private` is unreachable from the API (`anon` and `authenticated` have no grants) | `src/test/db/ssc/roleMatrix.test.ts` |
| No code outside `src/sawasawa/` names the survivor schema or function | `src/test/moduleIsolation.test.ts` |
| Files: a stored file is visible only to people allowed to see its record, so nobody else can get a signed link | `src/test/db/coreFiles.test.ts`, `src/test/db/ssc/coordination.test.ts` |
| Cross-module report: modules a caller holds no role in are never returned; small Sawa Sawa counts are hidden; the views can't be read directly; each run is audited | `src/test/db/ssc/hardening.test.ts` |
| Sync conflicts: only the author, the organisation's supervisor and coordinators see them; nobody can write them directly | `src/test/db/ssc/hardening.test.ts` |
| Module roles reproduce every legacy RePropulse and Scorecard permission exactly | `src/test/db/coreModuleRoles.test.ts` |

The database tests run real Postgres (PGlite) with the real migration files, in every `npm test` and in CI.

One limit applies to all of them: they start from `supabase/tests/stubs/legacy_stubs.sql`, a copy of the parts of the live schema that predate the migrations. They prove the new layer, not the legacy tables.

## Survivor identity

- **Where it lives.** Survivor names and contacts are stored only in `ssc_private.survivors`, as AES-256-GCM ciphertext.
- **Where the key lives.** The key (`SSC_FIELD_KEY`) is a secret of the `ssc-survivor` Edge Function. It is never in the database, the browser or the logs. Someone with a full database dump still can't read a name.
- **What is in the case records.** Cases hold only a pseudonym (`SV-…`). The pseudonym is bound into each ciphertext, so a ciphertext copied onto another survivor's row fails to decrypt instead of showing the wrong person.
- **Who can read.** The handling SSC, and the partner supervisor of the case's organisation. Coordinators, M&E officers, viewers and platform admins cannot.
- **The order of checks.**
  1. The function first asks the database, as the caller, to authorise the read; this writes a `view` audit entry.
  2. Only then does it load the ciphertext with the service role.
- **On screen.** Details hide again after two minutes and when the page is left. Responses are never cached.
- **Bulk reading is limited (new).** A user may read 60 survivor records and create 30 per hour. Beyond that the function answers 429. The limiter fails open, like sign-in: if the limiter itself is down, the request goes through and the outage is reported to Sentry. An explicit "over the limit" always blocks.

### Rotating SSC_FIELD_KEY

Rotate only if you suspect the key was exposed: a leaked secret, or a departed person who had it. Rotation is now supported in code (`importFieldKeyRing` in `_shared/ssc/fieldCrypto.ts`):

| Secret | Meaning |
|---|---|
| `SSC_FIELD_KEY` | The current key. Everything new is encrypted with it |
| `SSC_FIELD_KEY_VERSION` | Its version label, `v1` by default; the label is stored in front of each ciphertext |
| `SSC_FIELD_KEY_PREVIOUS`, `SSC_FIELD_KEY_PREVIOUS_VERSION` | The old key, used only to read records written before the rotation |

Steps:

1. **Make a new key:** `openssl rand -base64 32`. Store it in the password manager next to the old one.
2. **Set the secrets** and redeploy `ssc-survivor`:
   ```
   npx --yes supabase@2 secrets set SSC_FIELD_KEY=<new> SSC_FIELD_KEY_VERSION=v2 SSC_FIELD_KEY_PREVIOUS=<old> SSC_FIELD_KEY_PREVIOUS_VERSION=v1 --project-ref zvaurxgtttrgyvjzoedc
   npx --yes supabase@2 functions deploy ssc-survivor --project-ref zvaurxgtttrgyvjzoedc --use-api
   ```
   New survivors are now encrypted with v2. Existing ones are still readable with v1.
3. **Re-encrypt existing records to v2.** As a platform admin (RePropulse `admin`), open `/sawasawa/key-rotation` and press **Re-encrypt**. The page calls `ssc-survivor` with `{action: 'rekey'}` in batches of 200 until no record is left on the old key, and shows how many were rewritten, how many changed during the run, and how many could not be read. Before starting, the function checks as the caller that they are a platform admin (`ssc_authorise_rekey`). Only after that does it use the service role. Each batch is recorded in `core_audit_log` as entity `ssc_key_rotation`, with counts only. Each record is decrypted and re-encrypted inside the function, and no plaintext leaves it. Each record is replaced only if it is unchanged since it was read, so an edit made during the run is never overwritten. If the run stops, press the button again; it carries on from the records still on the old key.
4. **Remove the old key.** Only after the page says every record is on the current key (and *could not be read* is 0): unset `SSC_FIELD_KEY_PREVIOUS` and `SSC_FIELD_KEY_PREVIOUS_VERSION`, then redeploy. Any record still on v1 would then be unreadable; `src/test/sscSurvivor.test.ts` checks this.

**A bug was found and fixed while building step 3.** The Phase 2 migration allowed only ciphertexts starting with `v1:` in `ssc_private.survivors` (`survivors_name_enc_check`, `survivors_contact_enc_check`). After a rotation, every new survivor would therefore have been refused. Migration `20261209090300_ssc_survivor_rekey.sql` widens both checks to any `v<number>:` prefix, and `src/test/db/ssc/rekey.test.ts` checks this. **Do not rotate the key in production before that migration is applied.**

**If the key is lost, survivor names and contacts cannot be recovered.** Keep two copies in the password manager, held by different people.

## File links

| Files | Link lifetime | Checked before signing |
|---|---|---|
| Sawa Sawa attachments (`ssc-files` bucket, `core_files`) | 60 seconds (`SIGNED_URL_SECONDS` in `src/core/files/files.ts`), made on each click and never stored | Yes: the storage policy joins `core_files` and checks the caller's role for that organisation |
| RePropulse case and judgment documents (legacy buckets) | 1 hour, and the link is **stored** in the record | Partly. Flagged in [architecture-audit.md](../architecture-audit.md); pre-existing and outside this module |

Sawa Sawa never stores a signed link. The case form also tells users not to upload photos that identify a survivor.

## Rate limits

| Action | Limit | Where it is enforced |
|---|---|---|
| Read a survivor's details | 60 per user per hour | `ssc-survivor` function (server) |
| Create a survivor record | 30 per user per hour | `ssc-survivor` function (server) |
| Import champions from CSV | 10 per user per hour | `check_rate_limit('ssc-champion-import:<user>')`, called by the browser before importing |
| Sign-in, sign-up, password reset, email, report export, RePropulse bulk uploads | Unchanged | Existing |

`20261209090200_ssc_rate_limit_keys.sql` adds the import key to the allow-list in `check_rate_limit`. The function is otherwise identical, and a test confirms every existing key still works and other keys are still refused.

The import limit is checked by the browser, like the existing RePropulse bulk uploads, so a caller that skips the app is not limited. That is acceptable here: only supervisors and coordinators can insert champions at all (RLS), and champion records hold no survivor data.

## Offline entry

The full design is in [sawasawa.md](../sawasawa.md#offline-entry).

- **What may wait on the phone.** Only headcount sessions, meetings, anonymous surveys, and training attendance and scores. Cases, referrals, survivor identity and lists of names always need a connection.
- **The queue refuses** any field named like a survivor, pseudonym, contact, phone, email, full name or attendee list (`assertQueueable`), so a later code change can't slip one in unnoticed.
- **Queued entries are plain data in the browser's IndexedDB.** Anyone with the phone unlocked, and the browser profile open, could read session notes and meeting action points typed offline. Field staff should not write names in those fields. Encrypting the queue on the phone was considered and not done: the key would have to sit in the same browser, so it would add little.
- **Cached lists are deleted on sign-out.** These are the organisations, districts, guides, entities, providers, champion names and the user's roles. Unsent entries are kept so work is not lost, and only the same user can send them.
- **Every entry is sent with the user's own session.** RLS applies exactly as online. A user who lost their role while offline has their entries refused, kept and shown as needing attention.

## Uganda Data Protection and Privacy Act, 2019

This maps the Act's main duties to what the system does. **It is not legal advice:** the section references are for orientation, and should be confirmed by Afya na Haki's data protection officer or counsel.

| Duty (Act, 2019) | How the system meets it | Gap or action |
|---|---|---|
| Principles: accountability, lawful processing, minimisation, security (s. 3) | Case records hold a pseudonym, sex, age band and district, not identity. Identity sits apart, encrypted, readable by two people per case. Indicators and exports hold totals only | None in code |
| Consent to collection (s. 7) | Consent forms can be attached to a case | **No explicit consent field.** Recommend a required "consent obtained (yes / by guardian)" field on the case form |
| Children's data needs a parent or guardian's consent (s. 8) | Age bands include under-15 and 15–19 | **Same as above:** record guardian consent for survivors under 18 |
| Special personal data, such as health and sexual life (s. 9) | Case types and referrals can reveal both. They are treated as the most sensitive tier: field staff of the organisation only, audited | None in code |
| Information to the data subject before collection (s. 13) | Not in the system: the SSC explains this in person | **Recommend a short script** for SSCs, kept in the dialogue guides |
| Retention no longer than needed (s. 18) | Nothing is deleted automatically. The "retention" job tracks active champions, not records | **Decide a retention period** for closed cases and survivor identity. Deleting a `ssc_private.survivors` row would remove identity and keep the anonymous counts. Not built |
| Processing or storing data outside Uganda (s. 19) | Data is hosted on Supabase (project `zvaurxgtttrgyvjzoedc`) | **Confirm the hosting region,** and that the Act's conditions for storage outside Uganda are met (adequate protection or consent) |
| Security safeguards (s. 20) | Encryption of identity; RLS; append-only audit log; 60-second file links; rate limits; no survivor data in notifications, exports or offline storage | None beyond the open items below |
| Data processors (s. 21) | Supabase, Vercel, Resend (email) and, if enabled, the SMS provider | **Check data processing agreements** with each. Only case numbers, never identity, go to Resend or SMS |
| Breach notification to the Authority (s. 23) | The audit log records who viewed which survivor and when, so an investigation can scope a breach | **Write a breach procedure:** who decides, who notifies the Personal Data Protection Office, and in what time |
| Data subject's right of access and correction (ss. 24, 29) | A handling SSC or supervisor can read a survivor's details | **No way yet to correct or delete** a survivor's name or contact. Recommend an audited function for supervisors |
| Registration with the Personal Data Protection Office (Regulations, 2021) | Not a system matter | Confirm Afya na Haki and partner organisations are registered as data collectors or controllers |

## Open items

These are not blocking for the pilot unless the data protection officer decides otherwise. Ordered by how much survivor protection each adds.

1. **Consent field on the case form,** with guardian consent for under-18s (ss. 7, 8). Needs the programme's wording.
2. **Retention period and deletion** for closed cases and survivor identity (s. 18). Needs a programme decision; deletion can then be a scheduled job.
3. **Correcting and deleting survivor details** (ss. 24, 29): an audited `ssc-survivor` action for the organisation's supervisor.
4. **Confirm the Supabase hosting region** and the processing agreements with Supabase, Vercel, Resend and any SMS provider (ss. 19, 21).
5. **Breach procedure** (s. 23). This is a document, not code.
6. **Server-side limit on case creation.** Today only survivor creation is limited (30 per hour), which in practice also limits cases.
