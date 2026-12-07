# Hotfix: close admin self-escalation and the open email relay

Base: `master`. Opened before the Sawa Sawa phases (PR 0 to PR 3), which are stacked on this branch.

## Summary
Three security and reliability fixes found during the Phase 0 discovery work. Two are serious enough to ship ahead of everything else.

### 1. Any signed-in user could make themselves an admin (critical)
`protect_privileged_profile_columns()` is the trigger meant to stop users changing their own `is_moderator`, `role` and `is_admin`. It is declared `SECURITY DEFINER`, so inside it `current_user` is its owner, `postgres`. Its check excludes `postgres`, so it never reverts anything.

Combined with the row-only policy "Users can update own profile", any signed-in user can run this from the browser and gain full admin access:

```sql
update profiles set is_admin = true where id = auth.uid()
```

`is_scorecard_editor` was never locked at all.

This was reproduced on a real Postgres engine. `src/test/db/profilePrivilegeLock.test.ts` includes a test that demonstrates the flaw on the deployed definition.

**Fix:** the function now runs as `SECURITY INVOKER`, locks `is_scorecard_editor` too, and recognises the service role on both PostgREST claim formats. The admin RPCs (`admin_set_*`, owned by `postgres`), service-role Edge Functions and SQL Editor sessions keep working, and tests cover each of them.

**Check production after applying.** The migrations can't show whether anyone has already used this. Run this as a read-only query in the SQL Editor:

```sql
select id, email, is_admin, is_moderator, is_scorecard_editor, role
from profiles
where is_admin or is_moderator or is_scorecard_editor or role <> 'user'
order by email;
```

Compare the result with the hard-coded allow-lists in `20261001080030_auto_grant_scorecard_editor_on_signup.sql` and anyone granted through the admin screens. Check the remaining `audit_logs` rows for unexplained changes. Note that `audit_logs` was itself editable by moderators, so it may be incomplete.

### 2. `send-email` was an open relay (high)
Any signed-in user could send any subject and raw HTML to any address under the ReproPulse sender, so it could be used for phishing.

**Fix:**
- **Recipients are checked** by a new database function, `email_recipient_allowed`. The caller may email themselves. Anyone may email a moderator or admin. Moderators and admins may email any registered user. Everything else is refused, including outside addresses. The check fails closed.
- **The browser sends plain text only** (`subject`, `heading`, `body`). The function escapes it and renders the branded HTML itself. Caller text can no longer become markup or a link. Raw `html` is rejected, and subjects can't contain line breaks.
- **All 11 email calls in the app are updated** to the new shape. The template moved from `src/lib/emailTemplates.ts` (deleted) to `supabase/functions/_shared/emailTemplate.ts`.

### 3. Stored document links could not be refreshed (bug)
`getFreshFileUrl` read the bucket name as `sign` or `public`, so re-signing an expired stored link always failed. Document preview and download broke about an hour after upload. It now parses both URL forms and leaves public-bucket URLs alone.

## Migrations (apply in this order)
1. `20261207090000_enforce_privileged_profile_column_lock.sql`: replaces one trigger function. No data change.
2. `20261207090100_restrict_email_recipients.sql`: adds one function. No data change.

Both are additive in effect. Nothing is dropped or renamed. Rollback steps are in each file's header.

## Deploy order (important)
1. Apply both migrations.
2. Deploy the Edge Function:

   ```
   npx --yes supabase@2 functions deploy send-email --project-ref zvaurxgtttrgyvjzoedc --use-api
   ```

3. Merge this PR so Vercel deploys the new frontend.

Between steps 2 and 3, browsers still running the old frontend send `html` and get a 400 error, so their notification emails are skipped. All emails are best effort and never block the action, and a page reload picks up the new frontend.

## Risk to existing data
- **Data:** none. No rows are changed.
- **Behaviour change 1:** users can no longer change their own role flags, which was always the intent.
- **Behaviour change 2:** emails to addresses outside the platform are refused. No current feature sends those.

## Tests
- **Database security tests on a real Postgres engine** (`src/test/db/`, run by `npm test`). They use PGlite, a new dev dependency (`@electric-sql/pglite@0.2.17`), so no Docker is needed. The approach is documented in `docs/TESTING_STRATEGY.md`.
  - Profile lock: the flaw reproduced, the fix blocks it, ordinary profile edits still work, admin and service-role paths still work, and non-admins are refused.
  - Recipient rule: each allowed case, the refused cases, and anonymous callers.
- **Email template** (`src/test/emailTemplate.test.ts`): escaping, size limits and header injection.
- **Storage URLs** (`src/lib/storage.test.ts`): parsing and re-signing.
- **Results:** `npm test` passes, the type check is within its baseline, the build succeeds and lint-diff passes.

## Manual test
1. In the Supabase SQL Editor, set the role selector to `authenticated` and choose an ordinary test user to impersonate. Then run:

   ```sql
   update profiles set is_admin = true where id = auth.uid() returning is_admin;
   ```

   It should return `false`. Before this fix it returned `true`, so if you try this on production first, revert that user afterwards.
2. As an admin, grant and revoke a moderator and a scorecard editor from the Admin menu. Both should still work, and the user should get the notification email.
3. Submit a case. The confirmation email and the moderator alert should both arrive.
4. Open an older document, at least an hour after upload. The preview should load.

## Open questions
- Should the email allow-lists in the database be replaced by an admin-managed table? That is planned in Phase 1 as module roles.
- `audit_logs` is still editable by moderators. Phase 1 adds a new append-only log and proposes locking this one.
