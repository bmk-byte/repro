/*
  # Limit who the send-email Edge Function may write to

  1. Problem
    - send-email checked only that the caller was signed in, then sent any
      subject and HTML to any address under the ReproPulse sender. Because
      sign-up is open, anyone could use it to send phishing email.

  2. Change
    - email_recipient_allowed(p_recipient) answers, for the signed-in
      caller, whether the app has a reason to email that address. It covers
      every email the app sends today:
        - the caller themselves (submission confirmations);
        - a moderator or admin (new-submission and rapid-response alerts);
        - any registered user, when the caller is a moderator or admin
          (moderation decisions, moderator/admin grant and revoke notices).
      Everything else, including addresses that belong to no profile, is
      refused.
    - send-email (supabase/functions/send-email) calls this before sending
      and refuses when it is false or cannot be checked.

  3. Rollback
    - DROP FUNCTION public.email_recipient_allowed(text); and redeploy the
      previous send-email.
*/

CREATE OR REPLACE FUNCTION public.email_recipient_allowed(p_recipient text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $$
  WITH caller AS (
    SELECT lower(email) AS email, (coalesce(is_moderator, false) OR is_admin) AS is_staff
    FROM profiles
    WHERE id = auth.uid()
  ),
  recipient AS (
    SELECT (coalesce(is_moderator, false) OR is_admin) AS is_staff
    FROM profiles
    WHERE lower(email) = lower(trim(p_recipient))
    LIMIT 1
  )
  SELECT coalesce(
    (SELECT
       caller.email = lower(trim(p_recipient))
       OR (SELECT is_staff FROM recipient)
       OR (caller.is_staff AND EXISTS (SELECT 1 FROM recipient))
     FROM caller),
    false
  )
$$;

REVOKE ALL ON FUNCTION public.email_recipient_allowed(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.email_recipient_allowed(text) TO authenticated;
