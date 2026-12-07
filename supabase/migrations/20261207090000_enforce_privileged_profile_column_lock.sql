/*
  # Make the privileged-column lock on profiles actually apply

  1. Problem
    - protect_privileged_profile_columns() (latest in
      20260903080000_add_admin_role.sql) is meant to stop a signed-in user from
      changing their own is_moderator, role or is_admin through the
      "Users can update own profile" policy.
    - It is declared SECURITY DEFINER. Inside a SECURITY DEFINER function
      current_user is the function's owner (postgres), so its check
      `current_user NOT IN ('service_role', 'supabase_admin', 'postgres')` is
      always false and the columns are never reverted. A client could run
      `update profiles set is_admin = true where id = auth.uid()`.
      Reproduced on a real Postgres engine: see
      src/test/db/profilePrivilegeLock.test.ts.
    - is_scorecard_editor (added in 20261001075948_create_scorecard_schema.sql)
      was never in the lock at all.

  2. Fix
    - Run the trigger function as SECURITY INVOKER, so current_user is the
      caller's role (authenticated for browser sessions).
    - Lock is_scorecard_editor as well.
    - Read the role claim from both the legacy `request.jwt.claim.role`
      setting and the current `request.jwt.claims` JSON, so service-role
      requests are recognised on either PostgREST version.

  3. Trusted writers keep working
    - admin_set_moderator / admin_set_admin / admin_set_scorecard_editor are
      SECURITY DEFINER functions owned by postgres; when they UPDATE profiles,
      this trigger sees current_user = postgres.
    - Service-role calls (the delete-account Edge Function) run as service_role.
    - SQL Editor sessions run as postgres.
    - The app.trusted_profile_write escape hatch is unchanged.

  4. Rollback
    - Re-run protect_privileged_profile_columns() from
      20260903080000_add_admin_role.sql (restores the ineffective lock).
*/

CREATE OR REPLACE FUNCTION public.protect_privileged_profile_columns()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY INVOKER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_claim_role text := coalesce(
    nullif(current_setting('request.jwt.claim.role', true), ''),
    nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role'
  );
BEGIN
  IF v_claim_role IS DISTINCT FROM 'service_role'
     AND current_user NOT IN ('service_role', 'supabase_admin', 'postgres')
     AND current_setting('app.trusted_profile_write', true) IS DISTINCT FROM 'on' THEN
    NEW.is_moderator := OLD.is_moderator;
    NEW.role := OLD.role;
    NEW.is_admin := OLD.is_admin;
    NEW.is_scorecard_editor := OLD.is_scorecard_editor;
  END IF;

  RETURN NEW;
END;
$function$;
