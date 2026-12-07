/*
  # Core: notifications and scheduled jobs

  1. Why
    - Sawa Sawa needs alerts that are never sent twice (the 48-hour case
      clock re-checks every 15 minutes) and that reach people in the app as
      well as by email. Today's `notifications` and `notification_queue`
      tables were created outside the migrations and nothing in the app
      reads them; they are left exactly as they are.

  2. Changes (all new)
    - core_notification_types: each kind of notification, its module and
      the channels it goes out on (in_app, email, sms).
    - core_notifications: in-app notifications. A user reads and marks read
      only their own. Nobody inserts from the browser: Edge Functions do,
      with the service role, through supabase/functions/_shared/notify.ts.
    - core_notification_deliveries: one row per (dedupe key, user, channel).
      The unique key is what makes a re-run job send nothing new.
      core_claim_delivery() claims a slot and says whether it was new.
    - core_scheduler_runs: a record of each scheduled job run, for admins.
    - core_notifications is added to the Realtime publication (if present)
      so the bell updates live. Realtime applies RLS, so users only receive
      their own rows.

  3. Not in this migration
    - The pg_cron schedule that calls the `scheduler` Edge Function. It
      needs secrets in Vault first (see docs/scheduler.md) and arrives with
      the first real job in Phase 2.

  4. Rollback
    - DROP the four tables and two functions. Nothing else depends on them.
*/

CREATE TABLE IF NOT EXISTS public.core_notification_types (
  key text PRIMARY KEY,
  module text NOT NULL REFERENCES public.core_modules(key),
  description text NOT NULL,
  channels text[] NOT NULL DEFAULT ARRAY['in_app']
    CHECK (channels <@ ARRAY['in_app', 'email', 'sms']::text[] AND cardinality(channels) > 0)
);
ALTER TABLE public.core_notification_types ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Signed-in users read notification types" ON public.core_notification_types
  FOR SELECT TO authenticated USING (true);
REVOKE ALL ON public.core_notification_types FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.core_notification_types TO authenticated;
GRANT SELECT ON public.core_notification_types TO service_role;

INSERT INTO public.core_notification_types (key, module, description, channels) VALUES
  ('repropulse.test', 'repropulse', 'Test notification an admin can send to themselves', ARRAY['in_app'])
ON CONFLICT (key) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.core_notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  module text NOT NULL REFERENCES public.core_modules(key),
  type text NOT NULL REFERENCES public.core_notification_types(key),
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  body text CHECK (length(body) <= 2000),
  -- In-app path to open, e.g. /sawasawa/cases/<id>. Must be a local path.
  link text CHECK (link IS NULL OR (link LIKE '/%' AND link NOT LIKE '//%')),
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_core_notifications_user_unread
  ON public.core_notifications (user_id, created_at DESC) WHERE read_at IS NULL;

ALTER TABLE public.core_notifications ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Users read their own notifications" ON public.core_notifications
  FOR SELECT TO authenticated USING (user_id = auth.uid());
CREATE POLICY "Users mark their own notifications read" ON public.core_notifications
  FOR UPDATE TO authenticated USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());
REVOKE ALL ON public.core_notifications FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.core_notifications TO authenticated;
GRANT UPDATE (read_at) ON public.core_notifications TO authenticated;
GRANT SELECT, INSERT ON public.core_notifications TO service_role;

CREATE TABLE IF NOT EXISTS public.core_notification_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  dedupe_key text NOT NULL CHECK (length(dedupe_key) BETWEEN 1 AND 300),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  channel text NOT NULL CHECK (channel IN ('in_app', 'email', 'sms')),
  status text NOT NULL DEFAULT 'claimed' CHECK (status IN ('claimed', 'sent', 'failed', 'skipped')),
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (dedupe_key, user_id, channel)
);
ALTER TABLE public.core_notification_deliveries ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Admins read deliveries" ON public.core_notification_deliveries
  FOR SELECT TO authenticated USING (public.current_user_is_admin());
REVOKE ALL ON public.core_notification_deliveries FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.core_notification_deliveries TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.core_notification_deliveries TO service_role;

-- Claims the right to send one notification to one user on one channel.
-- Returns true only the first time for a given key; a re-run gets false and
-- sends nothing.
CREATE OR REPLACE FUNCTION public.core_claim_delivery(p_dedupe_key text, p_user_id uuid, p_channel text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $$
DECLARE
  v_id uuid;
BEGIN
  INSERT INTO core_notification_deliveries (dedupe_key, user_id, channel)
  VALUES (p_dedupe_key, p_user_id, p_channel)
  ON CONFLICT (dedupe_key, user_id, channel) DO NOTHING
  RETURNING id INTO v_id;
  RETURN v_id IS NOT NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.core_finish_delivery(
  p_dedupe_key text, p_user_id uuid, p_channel text, p_status text, p_error text DEFAULT NULL
)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $$
  UPDATE core_notification_deliveries
  SET status = p_status, error = left(p_error, 1000), updated_at = now()
  WHERE dedupe_key = p_dedupe_key AND user_id = p_user_id AND channel = p_channel
$$;

REVOKE ALL ON FUNCTION public.core_claim_delivery(text, uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.core_finish_delivery(text, uuid, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.core_claim_delivery(text, uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.core_finish_delivery(text, uuid, text, text, text) TO service_role;

CREATE TABLE IF NOT EXISTS public.core_scheduler_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job text NOT NULL,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  status text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'succeeded', 'failed')),
  details jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS idx_core_scheduler_runs_job ON public.core_scheduler_runs (job, started_at DESC);
ALTER TABLE public.core_scheduler_runs ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Admins read scheduler runs" ON public.core_scheduler_runs
  FOR SELECT TO authenticated USING (public.current_user_is_admin());
REVOKE ALL ON public.core_scheduler_runs FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.core_scheduler_runs TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.core_scheduler_runs TO service_role;

-- Live updates for the bell. Skipped where Realtime is not installed.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime')
     AND NOT EXISTS (
       SELECT 1 FROM pg_publication_tables
       WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'core_notifications'
     ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.core_notifications;
  END IF;
END
$$;
