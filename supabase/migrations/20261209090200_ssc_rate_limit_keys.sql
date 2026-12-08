/*
  # Rate limits for Sawa Sawa

  1. Changes
    - check_rate_limit(): the browser may now also send
        ssc-champion-import:<own user id>   (Sawa Sawa champion CSV import)
      Everything else is copied unchanged from
      20261120120000_restrict_rate_limit_keys.sql: the same keys stay
      allowed, any other key from a client role is still refused, and the
      service role and direct database sessions stay unrestricted.
    - Survivor identity reads and creates are limited inside the
      ssc-survivor Edge Function with the service role
      (ssc-survivor-read:<user id>, ssc-survivor-create:<user id>), which
      needs no change here.

  2. Risk: this replaces a function the existing app uses (password reset,
    send-email, report export, bulk uploads). The body is identical apart
    from one extra allowed key; src/test/db/rateLimitKeys.test.ts checks
    every existing key still works and other keys are still refused.

  3. Rollback: re-run check_rate_limit from
    20261120120000_restrict_rate_limit_keys.sql.
*/

create or replace function public.check_rate_limit(p_key text, p_max_count int, p_window_seconds int)
returns boolean
language plpgsql
security definer
set search_path = 'pg_catalog', 'public'
as $$
declare
  v_count int;
  v_role text := coalesce(auth.role(), '');
  v_uid text := auth.uid()::text;
begin
  -- Client roles may only touch keys the browser legitimately sends, and
  -- per-user keys only for themselves. Server (service_role) and direct
  -- database sessions are trusted.
  if v_role in ('anon', 'authenticated') then
    if not (
      p_key like 'pwreset:%'
      or (v_uid is not null and p_key in (
        'send-email:' || v_uid,
        'report-export:' || v_uid,
        'bulk-case-upload:' || v_uid,
        'bulk-rapid-response-upload:' || v_uid,
        'ssc-champion-import:' || v_uid
      ))
    ) then
      raise exception 'rate limit key not permitted for this caller'
        using errcode = '42501';
    end if;
  end if;

  insert into public.rate_limits (key, count, window_start)
  values (p_key, 1, now())
  on conflict (key) do update
    set count = case
          when public.rate_limits.window_start <= now() - make_interval(secs => p_window_seconds)
            then 1
          else public.rate_limits.count + 1
        end,
        window_start = case
          when public.rate_limits.window_start <= now() - make_interval(secs => p_window_seconds)
            then now()
          else public.rate_limits.window_start
        end
  returning count into v_count;

  return v_count <= p_max_count;
end;
$$;

revoke all on function public.check_rate_limit(text, int, int) from public;
grant execute on function public.check_rate_limit(text, int, int) to anon, authenticated, service_role;
