# Scheduled jobs

Jobs run in the Edge Function `scheduler`. pg_cron calls it through pg_net every few minutes with the job name and a shared secret. Each run is recorded in `core_scheduler_runs`, which admins can read.

```
pg_cron ──(pg_net POST, x-scheduler-secret)──▶ Edge Function `scheduler` ──▶ job ──▶ core_scheduler_runs
```

Jobs:

| Job | Schedule | What it does |
|---|---|---|
| `heartbeat` | none (run by hand) | Proves the setup works |
| `ssc-rapid-response` | every 15 minutes | The Sawa Sawa 48-hour case clock: 24h, 36h and 48h alerts |
| `ssc-retention` | nightly | Works out which Sawa Sawa champions are active |

**No migration creates a cron schedule.** Schedules read secrets from Vault, so you create them by hand after the setup below; the SQL for the Sawa Sawa jobs is in [sawasawa.md](sawasawa.md#scheduling-the-jobs). Emails from jobs need the `RESEND_API_KEY` function secret (the same one `send-email` uses) and optionally `EMAIL_FROM`; without it, email deliveries are recorded as failed and in-app notifications still go out.

## One-time setup (you do this, once)

1. **Make a secret** of at least 32 characters, for example with `openssl rand -hex 32`. The function refuses every call if the secret is missing or shorter than 32 characters.
2. **Give it to the function:**
   ```
   npx --yes supabase@2 secrets set SCHEDULER_SECRET=<secret> --project-ref zvaurxgtttrgyvjzoedc
   ```
3. **Deploy the function.** Turn JWT verification off, because pg_cron has no user session and the shared secret is the check:
   ```
   npx --yes supabase@2 functions deploy scheduler --no-verify-jwt --project-ref zvaurxgtttrgyvjzoedc --use-api
   ```
4. **Store the secret and the project URL in Vault** so cron can read them without writing them into SQL. Run this in the SQL Editor:
   ```sql
   select vault.create_secret('<secret>', 'scheduler_secret');
   select vault.create_secret('https://zvaurxgtttrgyvjzoedc.supabase.co', 'project_url');
   ```
5. **Check it by hand** before any schedule exists:
   ```sql
   select net.http_post(
     url := (select decrypted_secret from vault.decrypted_secrets where name = 'project_url') || '/functions/v1/scheduler',
     headers := jsonb_build_object(
       'Content-Type', 'application/json',
       'x-scheduler-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'scheduler_secret')
     ),
     body := '{"job":"heartbeat"}'
   );
   -- A few seconds later:
   select job, status, details from core_scheduler_runs order by started_at desc limit 1;
   ```

## How a schedule looks

```sql
select cron.schedule('ssc-rapid-response', '*/15 * * * *', $$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'project_url') || '/functions/v1/scheduler',
    headers := jsonb_build_object('Content-Type', 'application/json',
      'x-scheduler-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'scheduler_secret')),
    body := '{"job":"ssc-rapid-response"}')
$$);
```

## Writing a job

- **Add it to `JOBS`** in `supabase/functions/scheduler/index.ts`. Keep its logic in a pure module under `_shared/` so Vitest can test it with a fixed clock.
- **Use `ctx.now`, never `Date.now()`**, so tests can fix the clock.
- **Jobs must be safe to run twice.** Send notifications through `notify()` with a dedupe key that names the event, such as `case:<id>:rr24`. A second run then sends nothing. See [core-platform.md](core-platform.md#notifications).
- **A job that throws is recorded as `failed`** with its message, and the function answers 500.

## Rotating the secret

1. Set a new function secret.
2. Update the Vault entry with `vault.update_secret`.

Calls between the two steps fail with 403 and are retried on the next tick.

## SMS

Jobs can send SMS through `notify()`, but **SMS is off**. Nothing is sent unless both of these hold:

1. **A provider is configured** in the scheduler function's secrets. Today only Africa's Talking is supported:
   ```
   npx --yes supabase@2 secrets set SMS_PROVIDER=africastalking AT_USERNAME=<username> AT_API_KEY=<key> --project-ref zvaurxgtttrgyvjzoedc
   ```
   `SMS_SENDER_ID` is optional. With `AT_USERNAME=sandbox`, messages go to Africa's Talking's sandbox, not to real phones. A half-set configuration (for example a missing key) turns SMS off and logs `scheduler: SMS disabled`; email and in-app notifications carry on.
2. **A notification type lists `sms`.** No type does yet. To add it to, say, the 48-hour breach alert:
   ```sql
   update core_notification_types set channels = array_append(channels, 'sms')
   where key = 'sawasawa.case_rr_breached' and not 'sms' = any(channels);
   ```

Numbers come from `profiles.phone_number` and are put in international form (+256 by default). Users with no usable number are recorded as `skipped`. Each message is at most two SMS segments (306 characters). Like email, it may carry the case number but never a survivor's details; `notify()` refuses text that looks like personal details.

Choosing a provider is an open question for the programme. Adding another provider is one more case in `createSmsProvider()` in `_shared/sms.ts`.
