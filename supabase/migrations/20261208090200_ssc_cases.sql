/*
  # Sawa Sawa Champions: case management and the 48-hour rapid response (brief §2.3)

  1. Survivor identity: schema ssc_private
    - ssc_private.survivors holds the name and contact, encrypted field by
      field (AES-GCM) by the `ssc-survivor` Edge Function with a key that
      lives only in that function's secrets, never in the database. Only
      the pseudonym ID ever leaves this schema.
    - The schema is not exposed to the API, and anon/authenticated have no
      privileges on it. Only the service role (inside `ssc-survivor`) reads
      or writes it, after ssc_authorise_survivor_* has checked the caller
      and written the audit entry.
    - Only the handling SSC and their organisation's partner supervisor
      pass that check (brief §2.1).

  2. Cases (public.ssc_cases): pseudonym, organisation, handling SSC,
    district/location, case type (taxonomy table, no free text), survivor
    sex and age band, timestamps, status. Status moves forward only:
      identified → documented → responded → referred → follow_up → closed | filed
    Every status change is written to ssc_case_events by trigger.
    identified_at always comes from the user; more than 24h in the past
    (setting) needs a backdating reason.

  3. Referrals and the provider directory.

  4. 48-hour rapid response: ssc_rapid_response_scan(now) is called by the
    scheduler every 15 minutes. The clock starts at identified_at and stops
    at first_response_at when first_response_type is one of the configured
    stop types (setting sawasawa.rr_stop_types; default all three; OPEN
    QUESTION). It returns who to notify at 24h (SSC) and 36h (SSC and
    supervisors) and marks the case breached at 48h.

  5. Case completeness (view): documented, ≥1 referral, ≥1 follow-up event,
    closed or filed.

  6. Access (RLS):
    - SSC: own cases (handling SSC) in their organisation; create and edit.
    - Partner supervisor: all cases of their organisation; create and edit.
    - Coordinator: read all cases (pseudonyms only).
    - M&E officer, programme officer, viewer: no access to cases.

  7. Rollback: drop the ssc_case*, ssc_referrals, ssc_providers objects and
    schema ssc_private (CASCADE) — only after exporting anything needed.
*/

-- ---------------------------------------------------------------------------
-- ssc_private: survivor identity
-- ---------------------------------------------------------------------------
CREATE SCHEMA IF NOT EXISTS ssc_private;
REVOKE ALL ON SCHEMA ssc_private FROM PUBLIC;
DO $$
BEGIN
  EXECUTE 'REVOKE ALL ON SCHEMA ssc_private FROM anon, authenticated';
END
$$;
GRANT USAGE ON SCHEMA ssc_private TO service_role;

CREATE TABLE IF NOT EXISTS ssc_private.survivors (
  pseudonym_id text PRIMARY KEY CHECK (pseudonym_id ~ '^SV-[A-Z0-9]{8}$'),
  organisation_id uuid NOT NULL REFERENCES public.core_organisations(id) ON DELETE RESTRICT,
  -- "v1:<iv base64>:<ciphertext base64>", written by ssc-survivor only.
  name_enc text NOT NULL CHECK (name_enc LIKE 'v1:%'),
  contact_enc text CHECK (contact_enc IS NULL OR contact_enc LIKE 'v1:%'),
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE ssc_private.survivors ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ssc_private.survivors FROM PUBLIC;
DO $$
BEGIN
  EXECUTE 'REVOKE ALL ON ssc_private.survivors FROM anon, authenticated';
END
$$;
GRANT SELECT, INSERT, UPDATE ON ssc_private.survivors TO service_role;
-- service_role bypasses RLS; nobody else has privileges. No policies needed.

-- Pending pseudonyms: issued by the authorise step, consumed by the insert,
-- so the service role can only create a survivor that a caller was
-- authorised to create, for that caller's organisation.
CREATE TABLE IF NOT EXISTS ssc_private.pending_survivors (
  pseudonym_id text PRIMARY KEY,
  organisation_id uuid NOT NULL,
  issued_to uuid NOT NULL,
  issued_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON ssc_private.pending_survivors FROM PUBLIC;
GRANT SELECT, DELETE ON ssc_private.pending_survivors TO service_role;

-- ---------------------------------------------------------------------------
-- Reference data
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.ssc_case_types (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE CHECK (code ~ '^[a-z][a-z0-9_]{1,60}$'),
  label text NOT NULL,
  placeholder boolean NOT NULL DEFAULT true,
  active boolean NOT NULL DEFAULT true,
  sort_order int NOT NULL DEFAULT 100
);

-- OPEN QUESTION: the programme has not set the taxonomy. These are
-- placeholders (placeholder = true) for coordinators to replace.
INSERT INTO public.ssc_case_types (code, label, sort_order) VALUES
  ('denial_of_contraception', 'Denial of contraception or family planning', 10),
  ('denial_of_safe_abortion_pac', 'Denial of safe abortion or post-abortion care', 20),
  ('forced_coerced_sterilisation', 'Forced or coerced sterilisation', 30),
  ('obstetric_violence', 'Obstetric violence, abuse or detention in facilities', 40),
  ('sexual_violence', 'Sexual violence', 50),
  ('child_forced_marriage', 'Child or forced marriage', 60),
  ('discrimination_srh_services', 'Discrimination in SRH services', 70),
  ('breach_of_confidentiality', 'Breach of confidentiality', 80),
  ('other_srhr_violation', 'Other SRHR violation', 999)
ON CONFLICT (code) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.ssc_providers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (length(name) BETWEEN 2 AND 200),
  type text NOT NULL CHECK (type IN ('health', 'legal', 'psychosocial', 'protection')),
  district_id uuid REFERENCES public.core_districts(id) ON DELETE SET NULL,
  phone text CHECK (length(phone) <= 40),
  email text CHECK (length(email) <= 200),
  address text CHECK (length(address) <= 300),
  active boolean NOT NULL DEFAULT true,
  created_by uuid DEFAULT auth.uid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- Cases
-- ---------------------------------------------------------------------------
CREATE SEQUENCE IF NOT EXISTS public.ssc_case_number_seq;

CREATE TABLE IF NOT EXISTS public.ssc_cases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  case_number text NOT NULL UNIQUE
    DEFAULT 'SSC-' || to_char(now(), 'YYYY') || '-' || lpad(nextval('public.ssc_case_number_seq')::text, 5, '0'),
  survivor_pseudonym_id text NOT NULL REFERENCES ssc_private.survivors(pseudonym_id) ON DELETE RESTRICT,
  organisation_id uuid NOT NULL REFERENCES public.core_organisations(id) ON DELETE RESTRICT,
  handling_champion_id uuid NOT NULL REFERENCES public.ssc_champions(id) ON DELETE RESTRICT,
  district_id uuid REFERENCES public.core_districts(id) ON DELETE SET NULL,
  location text CHECK (length(location) <= 200),
  case_type_id uuid NOT NULL REFERENCES public.ssc_case_types(id) ON DELETE RESTRICT,
  survivor_sex text NOT NULL CHECK (survivor_sex IN ('female', 'male', 'intersex', 'not_stated')),
  survivor_age_band text NOT NULL CHECK (survivor_age_band IN ('under_15', '15_19', '20_24', '25_49', '50_plus', 'not_stated')),
  identified_at timestamptz NOT NULL,
  backdate_reason text CHECK (length(backdate_reason) <= 500),
  documented_at timestamptz,
  first_response_at timestamptz,
  first_response_type text CHECK (first_response_type IN ('legal_advice', 'referral', 'intervention')),
  first_service_at timestamptz,
  closed_at timestamptz,
  status text NOT NULL DEFAULT 'identified'
    CHECK (status IN ('identified', 'documented', 'responded', 'referred', 'follow_up', 'closed', 'filed')),
  rr_breached_at timestamptz,
  created_by uuid DEFAULT auth.uid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (documented_at IS NULL OR documented_at >= identified_at),
  CHECK (first_response_at IS NULL OR first_response_at >= identified_at),
  CHECK (first_service_at IS NULL OR first_service_at >= identified_at),
  CHECK ((first_response_at IS NULL) = (first_response_type IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_ssc_cases_org ON public.ssc_cases (organisation_id, identified_at DESC);
CREATE INDEX IF NOT EXISTS idx_ssc_cases_handler ON public.ssc_cases (handling_champion_id);
CREATE INDEX IF NOT EXISTS idx_ssc_cases_rr_open ON public.ssc_cases (identified_at)
  WHERE rr_breached_at IS NULL AND first_response_at IS NULL;

CREATE TABLE IF NOT EXISTS public.ssc_case_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  case_id uuid NOT NULL REFERENCES public.ssc_cases(id) ON DELETE CASCADE,
  event_type text NOT NULL CHECK (event_type IN ('created', 'status_change', 'follow_up', 'note')),
  from_status text,
  to_status text,
  -- Never write names or contact details here: use the pseudonym.
  note text CHECK (length(note) <= 1000),
  actor uuid DEFAULT auth.uid(),
  occurred_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ssc_case_events_case ON public.ssc_case_events (case_id, occurred_at);

CREATE TABLE IF NOT EXISTS public.ssc_referrals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  case_id uuid NOT NULL REFERENCES public.ssc_cases(id) ON DELETE CASCADE,
  service_type text NOT NULL CHECK (service_type IN ('health', 'legal', 'psychosocial', 'protection')),
  provider_id uuid REFERENCES public.ssc_providers(id) ON DELETE RESTRICT,
  referral_date date NOT NULL,
  feedback_status text NOT NULL DEFAULT 'pending'
    CHECK (feedback_status IN ('pending', 'received_service', 'declined', 'unreachable')),
  service_received_on date,
  created_by uuid DEFAULT auth.uid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((feedback_status = 'received_service') = (service_received_on IS NOT NULL)),
  CHECK (service_received_on IS NULL OR service_received_on >= referral_date)
);
CREATE INDEX IF NOT EXISTS idx_ssc_referrals_case ON public.ssc_referrals (case_id);

-- ---------------------------------------------------------------------------
-- Access helpers
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.ssc_can_read_case(p_case uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog', 'public'
AS $$
  SELECT EXISTS (
    SELECT 1 FROM ssc_cases c WHERE c.id = p_case AND (
      ssc_is_coordinator() OR ssc_is_supervisor_of(c.organisation_id)
      OR (ssc_is_ssc_of(c.organisation_id) AND c.handling_champion_id = ssc_my_champion_id())))
$$;

CREATE OR REPLACE FUNCTION public.ssc_can_write_case(p_case uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog', 'public'
AS $$
  SELECT EXISTS (
    SELECT 1 FROM ssc_cases c WHERE c.id = p_case AND (
      ssc_is_supervisor_of(c.organisation_id)
      OR (ssc_is_ssc_of(c.organisation_id) AND c.handling_champion_id = ssc_my_champion_id())))
$$;

-- The only people who may see survivor identity (brief §2.1).
CREATE OR REPLACE FUNCTION public.ssc_can_view_survivor(p_case uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog', 'public'
AS $$ SELECT ssc_can_write_case(p_case) $$;

REVOKE ALL ON FUNCTION public.ssc_can_read_case(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.ssc_can_write_case(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.ssc_can_view_survivor(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ssc_can_read_case(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.ssc_can_write_case(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.ssc_can_view_survivor(uuid) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Survivor authorisation (called with the caller's JWT by ssc-survivor)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.ssc_authorise_survivor_create(p_organisation uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $$
DECLARE
  v_pseudonym text;
BEGIN
  IF NOT ssc_is_field_of(p_organisation) THEN
    RAISE EXCEPTION 'Only SSCs and supervisors of this organisation can register survivors' USING ERRCODE = '42501';
  END IF;
  LOOP
    v_pseudonym := 'SV-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8));
    EXIT WHEN v_pseudonym ~ '^SV-[A-Z0-9]{8}$'
      AND NOT EXISTS (SELECT 1 FROM ssc_private.survivors WHERE pseudonym_id = v_pseudonym)
      AND NOT EXISTS (SELECT 1 FROM ssc_private.pending_survivors WHERE pseudonym_id = v_pseudonym);
  END LOOP;
  INSERT INTO ssc_private.pending_survivors (pseudonym_id, organisation_id, issued_to)
  VALUES (v_pseudonym, p_organisation, auth.uid());
  PERFORM core_write_audit('sawasawa', p_organisation, 'ssc_survivor', v_pseudonym, 'create', '{}'::jsonb);
  RETURN v_pseudonym;
END;
$$;

-- Checks access, writes the 'view' audit entry FIRST, then returns the
-- pseudonym to read. If the audit write fails, nothing is read.
CREATE OR REPLACE FUNCTION public.ssc_authorise_survivor_read(p_case uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $$
DECLARE
  v_case ssc_cases%ROWTYPE;
BEGIN
  IF NOT ssc_can_view_survivor(p_case) THEN
    RAISE EXCEPTION 'You cannot see this survivor''s details' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_case FROM ssc_cases WHERE id = p_case;
  PERFORM core_write_audit('sawasawa', v_case.organisation_id, 'ssc_survivor', v_case.survivor_pseudonym_id, 'view',
    jsonb_build_object('case_id', p_case));
  RETURN v_case.survivor_pseudonym_id;
END;
$$;

-- Service role only: stores an encrypted survivor under a pseudonym that
-- an authorised caller was issued in the last 10 minutes.
CREATE OR REPLACE FUNCTION public.ssc_store_survivor(
  p_pseudonym text, p_issued_to uuid, p_name_enc text, p_contact_enc text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $$
DECLARE
  v_pending ssc_private.pending_survivors%ROWTYPE;
BEGIN
  DELETE FROM ssc_private.pending_survivors
  WHERE pseudonym_id = p_pseudonym AND issued_to = p_issued_to AND issued_at > now() - interval '10 minutes'
  RETURNING * INTO v_pending;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Unknown or expired pseudonym %', p_pseudonym USING ERRCODE = '42501';
  END IF;
  INSERT INTO ssc_private.survivors (pseudonym_id, organisation_id, name_enc, contact_enc, created_by)
  VALUES (p_pseudonym, v_pending.organisation_id, p_name_enc, p_contact_enc, p_issued_to);
END;
$$;

-- Service role only: the encrypted fields for a pseudonym.
CREATE OR REPLACE FUNCTION public.ssc_load_survivor(p_pseudonym text)
RETURNS TABLE (name_enc text, contact_enc text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $$ SELECT name_enc, contact_enc FROM ssc_private.survivors WHERE pseudonym_id = p_pseudonym $$;

REVOKE ALL ON FUNCTION public.ssc_authorise_survivor_create(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.ssc_authorise_survivor_read(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.ssc_store_survivor(text, uuid, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ssc_load_survivor(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ssc_authorise_survivor_create(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.ssc_authorise_survivor_read(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.ssc_store_survivor(text, uuid, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.ssc_load_survivor(text) TO service_role;

-- ---------------------------------------------------------------------------
-- Case rules
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.ssc_status_rank(p_status text)
RETURNS int LANGUAGE sql IMMUTABLE
AS $$
  SELECT CASE p_status
    WHEN 'identified' THEN 1 WHEN 'documented' THEN 2 WHEN 'responded' THEN 3
    WHEN 'referred' THEN 4 WHEN 'follow_up' THEN 5 WHEN 'closed' THEN 6 WHEN 'filed' THEN 6 END
$$;

CREATE OR REPLACE FUNCTION public.ssc_cases_before_write()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $$
DECLARE
  v_grace interval := make_interval(hours => coalesce((ssc_setting('backdate_grace_hours') #>> '{}')::int, 24));
  v_entered timestamptz := CASE WHEN TG_OP = 'INSERT' THEN now() ELSE OLD.created_at END;
BEGIN
  IF NEW.identified_at > now() + interval '5 minutes' THEN
    RAISE EXCEPTION 'identified_at cannot be in the future';
  END IF;
  IF (TG_OP = 'INSERT' OR NEW.identified_at IS DISTINCT FROM OLD.identified_at)
     AND NEW.identified_at < v_entered - v_grace
     AND length(coalesce(trim(NEW.backdate_reason), '')) < 5 THEN
    RAISE EXCEPTION 'A case identified more than % before it was entered needs a backdating reason', v_grace;
  END IF;

  IF (SELECT organisation_id FROM ssc_champions WHERE id = NEW.handling_champion_id) IS DISTINCT FROM NEW.organisation_id THEN
    RAISE EXCEPTION 'The handling SSC must belong to the case''s organisation';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF (SELECT organisation_id FROM ssc_private.survivors WHERE pseudonym_id = NEW.survivor_pseudonym_id)
       IS DISTINCT FROM NEW.organisation_id THEN
      RAISE EXCEPTION 'The survivor belongs to another organisation';
    END IF;
    IF NEW.status <> 'identified' THEN
      RAISE EXCEPTION 'New cases start as identified';
    END IF;
  ELSE
    IF NEW.organisation_id <> OLD.organisation_id OR NEW.survivor_pseudonym_id <> OLD.survivor_pseudonym_id
       OR NEW.case_number <> OLD.case_number THEN
      RAISE EXCEPTION 'A case''s organisation, survivor and number cannot change';
    END IF;
    IF NEW.handling_champion_id <> OLD.handling_champion_id
       AND auth.uid() IS NOT NULL
       AND NOT ssc_is_supervisor_of(NEW.organisation_id) THEN
      RAISE EXCEPTION 'Only a partner supervisor can reassign a case';
    END IF;
    IF OLD.status IN ('closed', 'filed') AND NEW.status <> OLD.status THEN
      RAISE EXCEPTION 'A % case cannot change status', OLD.status;
    END IF;
    IF ssc_status_rank(NEW.status) < ssc_status_rank(OLD.status) THEN
      RAISE EXCEPTION 'Status can only move forward (% → %)', OLD.status, NEW.status;
    END IF;
    IF OLD.status = 'identified' AND NEW.status IN ('referred', 'follow_up') THEN
      RAISE EXCEPTION 'Document and respond to a case before referring or following up';
    END IF;
  END IF;

  IF ssc_status_rank(NEW.status) >= 2 THEN
    NEW.documented_at := coalesce(NEW.documented_at, greatest(now(), NEW.identified_at));
  END IF;
  IF ssc_status_rank(NEW.status) >= 3 AND NEW.status NOT IN ('closed', 'filed') AND NEW.first_response_at IS NULL THEN
    RAISE EXCEPTION 'Record the first response (when and what) before marking the case %', NEW.status;
  END IF;
  IF NEW.status IN ('closed', 'filed') THEN
    NEW.closed_at := coalesce(NEW.closed_at, now());
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS ssc_cases_before_write ON public.ssc_cases;
CREATE TRIGGER ssc_cases_before_write BEFORE INSERT OR UPDATE ON public.ssc_cases
  FOR EACH ROW EXECUTE FUNCTION public.ssc_cases_before_write();

CREATE OR REPLACE FUNCTION public.ssc_cases_log_events()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO ssc_case_events (case_id, event_type, to_status, actor, occurred_at)
    VALUES (NEW.id, 'created', NEW.status, auth.uid(), now());
  ELSIF NEW.status IS DISTINCT FROM OLD.status THEN
    INSERT INTO ssc_case_events (case_id, event_type, from_status, to_status, actor, occurred_at)
    VALUES (NEW.id, 'status_change', OLD.status, NEW.status, auth.uid(), now());
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS ssc_cases_log_events ON public.ssc_cases;
CREATE TRIGGER ssc_cases_log_events AFTER INSERT OR UPDATE ON public.ssc_cases
  FOR EACH ROW EXECUTE FUNCTION public.ssc_cases_log_events();

-- A referral that delivered a legal or health service sets first_service_at.
CREATE OR REPLACE FUNCTION public.ssc_referrals_after_write()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $$
BEGIN
  IF NEW.service_type IN ('legal', 'health') AND NEW.service_received_on IS NOT NULL THEN
    UPDATE ssc_cases
    SET first_service_at = greatest(identified_at, NEW.service_received_on::timestamptz)
    WHERE id = NEW.case_id
      AND (first_service_at IS NULL OR first_service_at > greatest(identified_at, NEW.service_received_on::timestamptz));
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS ssc_referrals_after_write ON public.ssc_referrals;
CREATE TRIGGER ssc_referrals_after_write AFTER INSERT OR UPDATE ON public.ssc_referrals
  FOR EACH ROW EXECUTE FUNCTION public.ssc_referrals_after_write();

CREATE OR REPLACE FUNCTION public.ssc_touch_updated_at()
RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.updated_at := now(); RETURN NEW; END; $$;
DROP TRIGGER IF EXISTS ssc_referrals_touch ON public.ssc_referrals;
CREATE TRIGGER ssc_referrals_touch BEFORE UPDATE ON public.ssc_referrals
  FOR EACH ROW EXECUTE FUNCTION public.ssc_touch_updated_at();
DROP TRIGGER IF EXISTS ssc_providers_touch ON public.ssc_providers;
CREATE TRIGGER ssc_providers_touch BEFORE UPDATE ON public.ssc_providers
  FOR EACH ROW EXECUTE FUNCTION public.ssc_touch_updated_at();

-- ---------------------------------------------------------------------------
-- Completeness
-- ---------------------------------------------------------------------------
CREATE OR REPLACE VIEW public.ssc_case_completeness
WITH (security_invoker = true) AS
SELECT
  c.id AS case_id,
  c.documented_at IS NOT NULL AS documented,
  EXISTS (SELECT 1 FROM ssc_referrals r WHERE r.case_id = c.id) AS has_referral,
  EXISTS (SELECT 1 FROM ssc_case_events e WHERE e.case_id = c.id AND e.event_type = 'follow_up') AS has_follow_up,
  c.status IN ('closed', 'filed') AS closed_or_filed,
  (c.documented_at IS NOT NULL
   AND EXISTS (SELECT 1 FROM ssc_referrals r WHERE r.case_id = c.id)
   AND EXISTS (SELECT 1 FROM ssc_case_events e WHERE e.case_id = c.id AND e.event_type = 'follow_up')
   AND c.status IN ('closed', 'filed')) AS complete
FROM ssc_cases c;

-- ---------------------------------------------------------------------------
-- Policies
-- ---------------------------------------------------------------------------
ALTER TABLE public.ssc_case_types ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ssc_providers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ssc_cases ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ssc_case_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ssc_referrals ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Detail users read case types" ON public.ssc_case_types FOR SELECT TO authenticated
  USING (public.ssc_is_detail_user());
CREATE POLICY "Coordinators manage case types" ON public.ssc_case_types FOR ALL TO authenticated
  USING (public.ssc_is_coordinator()) WITH CHECK (public.ssc_is_coordinator());

CREATE POLICY "Detail users read providers" ON public.ssc_providers FOR SELECT TO authenticated
  USING (public.ssc_is_detail_user());
CREATE POLICY "Coordinators and supervisors manage providers" ON public.ssc_providers FOR ALL TO authenticated
  USING (public.ssc_is_coordinator() OR public.ssc_has_role(ARRAY['partner_supervisor']))
  WITH CHECK (public.ssc_is_coordinator() OR public.ssc_has_role(ARRAY['partner_supervisor']));

CREATE POLICY "Read cases in scope" ON public.ssc_cases FOR SELECT TO authenticated
  USING (public.ssc_is_coordinator() OR public.ssc_is_supervisor_of(organisation_id)
         OR (public.ssc_is_ssc_of(organisation_id) AND handling_champion_id = public.ssc_my_champion_id()));
CREATE POLICY "SSCs and supervisors record cases" ON public.ssc_cases FOR INSERT TO authenticated
  WITH CHECK (public.ssc_is_supervisor_of(organisation_id)
              OR (public.ssc_is_ssc_of(organisation_id) AND handling_champion_id = public.ssc_my_champion_id()));
CREATE POLICY "SSCs and supervisors update cases" ON public.ssc_cases FOR UPDATE TO authenticated
  USING (public.ssc_is_supervisor_of(organisation_id)
         OR (public.ssc_is_ssc_of(organisation_id) AND handling_champion_id = public.ssc_my_champion_id()))
  WITH CHECK (public.ssc_is_supervisor_of(organisation_id)
              OR (public.ssc_is_ssc_of(organisation_id) AND handling_champion_id = public.ssc_my_champion_id()));

CREATE POLICY "Read events of readable cases" ON public.ssc_case_events FOR SELECT TO authenticated
  USING (public.ssc_can_read_case(case_id));
CREATE POLICY "Record follow-ups and notes on writable cases" ON public.ssc_case_events FOR INSERT TO authenticated
  WITH CHECK (event_type IN ('follow_up', 'note') AND from_status IS NULL AND to_status IS NULL
              AND actor = auth.uid() AND occurred_at <= now() + interval '5 minutes'
              AND public.ssc_can_write_case(case_id));

CREATE POLICY "Read referrals of readable cases" ON public.ssc_referrals FOR SELECT TO authenticated
  USING (public.ssc_can_read_case(case_id));
CREATE POLICY "Record referrals on writable cases" ON public.ssc_referrals FOR INSERT TO authenticated
  WITH CHECK (public.ssc_can_write_case(case_id));
CREATE POLICY "Update referrals on writable cases" ON public.ssc_referrals FOR UPDATE TO authenticated
  USING (public.ssc_can_write_case(case_id)) WITH CHECK (public.ssc_can_write_case(case_id));

REVOKE ALL ON public.ssc_case_types, public.ssc_providers, public.ssc_cases, public.ssc_case_events,
  public.ssc_referrals, public.ssc_case_completeness FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.ssc_case_types, public.ssc_providers TO authenticated;
GRANT SELECT, INSERT ON public.ssc_cases TO authenticated;
GRANT UPDATE (handling_champion_id, district_id, location, case_type_id, survivor_sex, survivor_age_band,
  identified_at, backdate_reason, documented_at, first_response_at, first_response_type, first_service_at, status)
  ON public.ssc_cases TO authenticated;
GRANT SELECT, INSERT ON public.ssc_case_events TO authenticated;
GRANT SELECT, INSERT ON public.ssc_referrals TO authenticated;
GRANT UPDATE (provider_id, feedback_status, service_received_on) ON public.ssc_referrals TO authenticated;
GRANT SELECT ON public.ssc_case_completeness TO authenticated;
GRANT SELECT ON public.ssc_case_types, public.ssc_providers, public.ssc_cases, public.ssc_case_events,
  public.ssc_referrals, public.ssc_case_completeness TO service_role;
GRANT USAGE ON SEQUENCE public.ssc_case_number_seq TO authenticated;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['ssc_case_types', 'ssc_providers', 'ssc_cases', 'ssc_case_events', 'ssc_referrals'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON public.%I', t || '_audit', t);
    EXECUTE format('CREATE TRIGGER %I AFTER INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.core_audit_row_change(''sawasawa'')', t || '_audit', t);
  END LOOP;
END
$$;

-- ---------------------------------------------------------------------------
-- 48-hour rapid response
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.ssc_rr_stop_types()
RETURNS text[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog', 'public'
AS $$
  SELECT coalesce(ARRAY(SELECT jsonb_array_elements_text(ssc_setting('rr_stop_types'))),
                  ARRAY['legal_advice', 'referral', 'intervention'])
$$;

-- Whether a case's rapid response is complete (the clock has stopped).
CREATE OR REPLACE FUNCTION public.ssc_rr_stopped(p_first_response_at timestamptz, p_first_response_type text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog', 'public'
AS $$ SELECT p_first_response_at IS NOT NULL AND p_first_response_type = ANY (ssc_rr_stop_types()) $$;

CREATE OR REPLACE FUNCTION public.ssc_rapid_response_scan(p_now timestamptz DEFAULT now())
RETURNS TABLE (case_id uuid, case_number text, organisation_id uuid, stage text, recipients uuid[])
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $$
DECLARE
  r record;
  v_elapsed interval;
  v_stage text;
  v_ssc uuid;
  v_supervisors uuid[];
BEGIN
  FOR r IN
    SELECT c.* FROM ssc_cases c
    WHERE c.rr_breached_at IS NULL
      AND c.status NOT IN ('closed', 'filed')
      AND c.identified_at <= p_now - interval '24 hours'
      AND NOT ssc_rr_stopped(c.first_response_at, c.first_response_type)
  LOOP
    v_elapsed := p_now - r.identified_at;
    v_stage := CASE WHEN v_elapsed >= interval '48 hours' THEN '48h'
                    WHEN v_elapsed >= interval '36 hours' THEN '36h'
                    ELSE '24h' END;
    SELECT user_id INTO v_ssc FROM ssc_champions WHERE id = r.handling_champion_id;
    SELECT coalesce(array_agg(DISTINCT u.user_id), '{}') INTO v_supervisors
    FROM core_user_module_roles u
    WHERE u.module = 'sawasawa' AND u.role = 'partner_supervisor'
      AND u.organisation_id = r.organisation_id AND u.revoked_at IS NULL;

    IF v_stage = '48h' THEN
      UPDATE ssc_cases SET rr_breached_at = r.identified_at + interval '48 hours' WHERE id = r.id;
    END IF;

    case_id := r.id;
    case_number := r.case_number;
    organisation_id := r.organisation_id;
    stage := v_stage;
    recipients := ARRAY(
      SELECT DISTINCT x FROM unnest(
        CASE WHEN v_stage = '24h' THEN ARRAY[v_ssc] ELSE array_append(v_supervisors, v_ssc) END) AS x
      WHERE x IS NOT NULL);
    RETURN NEXT;
  END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION public.ssc_rr_stop_types() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.ssc_rr_stopped(timestamptz, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.ssc_rapid_response_scan(timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ssc_rr_stop_types() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.ssc_rr_stopped(timestamptz, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.ssc_rapid_response_scan(timestamptz) TO service_role;
