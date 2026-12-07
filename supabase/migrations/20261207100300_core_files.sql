/*
  # Core: file attachments on any record

  1. Why
    - Files today are uploaded per feature (case-documents, judgments, ...)
      with no table recording what belongs to which record, and paths that
      can be guessed. Sawa Sawa needs attachments on meeting minutes,
      registration documents, plans and agreements, with the same access
      rules as the record they belong to.

  2. Changes (additive; existing buckets and their policies are untouched)
    - core_settings: platform settings. Holds the upload size limit and the
      allowed file types.
    - Three private buckets, one per module: repropulse-files,
      scorecard-files, ssc-files. Type allowlist (PDF, images, docx, xlsx)
      and size limit set on the bucket too, so Storage itself enforces them.
    - core_files: one row per attachment (module, organisation, entity type
      and id, name, type, size, storage path, uploader). Created first, as
      'pending'; marked 'ready' once the upload succeeds.
    - core_file_access(module, organisation, entity type, entity id): THE
      rule for who may see a record's files. Phase 1: staff roles in the
      module for that organisation (never the plain 'member' role), plus
      the uploader. Modules refine it for their
      own entity types (Sawa Sawa does, in Phase 2).
    - storage.objects policies for the three buckets defer to core_files and
      core_file_access. A signed download URL can only be created by someone
      allowed to read the object, so permission is checked before any URL
      exists. The client asks for 60-second URLs.
    - Files are not deleted from the app: they may be evidence.

  3. Rollback
    - DROP the storage policies named "core files: ...", then core_files,
      core_file_access, core_settings; delete the three buckets if empty.
*/

CREATE TABLE IF NOT EXISTS public.core_settings (
  key text PRIMARY KEY,
  value jsonb NOT NULL,
  description text
);
ALTER TABLE public.core_settings ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Signed-in users read settings" ON public.core_settings
  FOR SELECT TO authenticated USING (true);
CREATE POLICY "Admins change settings" ON public.core_settings
  FOR UPDATE TO authenticated
  USING (public.current_user_is_admin()) WITH CHECK (public.current_user_is_admin());
REVOKE ALL ON public.core_settings FROM PUBLIC, anon, authenticated;
GRANT SELECT, UPDATE ON public.core_settings TO authenticated;

INSERT INTO public.core_settings (key, value, description) VALUES
  ('files.max_bytes', '10485760', 'Largest attachment allowed, in bytes (default 10 MB)'),
  ('files.allowed_mime_types', '["application/pdf", "image/jpeg", "image/png", "image/webp",
     "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
     "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"]',
   'File types attachments may have')
ON CONFLICT (key) DO NOTHING;

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
SELECT b.id, b.id, false, 10485760, ARRAY[
  'application/pdf', 'image/jpeg', 'image/png', 'image/webp',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
]
FROM (VALUES ('repropulse-files'), ('scorecard-files'), ('ssc-files')) AS b(id)
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.core_files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  module text NOT NULL REFERENCES public.core_modules(key),
  organisation_id uuid REFERENCES public.core_organisations(id) ON DELETE RESTRICT,
  entity_type text NOT NULL CHECK (entity_type ~ '^[a-z][a-z0-9_]{0,62}$'),
  entity_id text NOT NULL CHECK (entity_id ~ '^[A-Za-z0-9-]{1,100}$'),
  file_name text NOT NULL CHECK (length(file_name) BETWEEN 1 AND 255),
  mime_type text NOT NULL,
  size bigint NOT NULL CHECK (size > 0),
  storage_path text NOT NULL UNIQUE CHECK (storage_path ~ '^[A-Za-z0-9/._-]+$' AND storage_path NOT LIKE '%..%'),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'ready')),
  uploaded_by uuid DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE SET NULL,
  uploaded_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_core_files_entity ON public.core_files (module, entity_type, entity_id);
CREATE INDEX IF NOT EXISTS idx_core_files_org ON public.core_files (organisation_id);

-- Which bucket holds a module's files.
CREATE OR REPLACE FUNCTION public.core_module_bucket(p_module text)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE p_module
    WHEN 'repropulse' THEN 'repropulse-files'
    WHEN 'scorecard' THEN 'scorecard-files'
    WHEN 'sawasawa' THEN 'ssc-files'
  END
$$;

-- Folder every file of a record lives under: <org or 'global'>/<type>/<id>/
CREATE OR REPLACE FUNCTION public.core_file_prefix(p_organisation_id uuid, p_entity_type text, p_entity_id text)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT coalesce(p_organisation_id::text, 'global') || '/' || p_entity_type || '/' || p_entity_id || '/'
$$;

-- Who may see (and attach to) a record's files. Every signed-in user holds
-- the repropulse 'member' role, so "any role" would be far too wide: the
-- default is staff roles only. Sawa Sawa has no default (deny) until Phase 2
-- replaces this function with rules for its own entity types. Uploaders can
-- always see what they uploaded (see the policies below).
CREATE OR REPLACE FUNCTION public.core_file_access(
  p_module text,
  p_organisation_id uuid,
  p_entity_type text,
  p_entity_id text
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $$
  SELECT CASE p_module
    WHEN 'repropulse' THEN core_has_module_role('repropulse', ARRAY['moderator', 'partner_moderator', 'admin'], p_organisation_id)
    WHEN 'scorecard' THEN core_has_module_role('scorecard', ARRAY['editor'], p_organisation_id)
    ELSE false
  END
$$;

REVOKE ALL ON FUNCTION public.core_file_access(text, uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.core_file_access(text, uuid, text, text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.core_file_allowed(p_mime_type text, p_size bigint)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $$
  SELECT p_size <= (SELECT (value #>> '{}')::bigint FROM core_settings WHERE key = 'files.max_bytes')
     AND EXISTS (
       SELECT 1 FROM core_settings s, jsonb_array_elements_text(s.value) t
       WHERE s.key = 'files.allowed_mime_types' AND t = p_mime_type
     )
$$;

ALTER TABLE public.core_files ENABLE ROW LEVEL SECURITY;

CREATE POLICY "core files: read with access to the record"
  ON public.core_files FOR SELECT TO authenticated
  USING (
    uploaded_by = auth.uid()
    OR public.core_file_access(module, organisation_id, entity_type, entity_id)
  );

-- The path is fixed by the server-side shape check below, so a client
-- cannot point a row at someone else's object.
CREATE POLICY "core files: attach with access to the record"
  ON public.core_files FOR INSERT TO authenticated
  WITH CHECK (
    uploaded_by = auth.uid()
    AND status = 'pending'
    AND public.core_file_access(module, organisation_id, entity_type, entity_id)
    AND public.core_file_allowed(mime_type, size)
    AND left(storage_path, length(public.core_file_prefix(organisation_id, entity_type, entity_id)))
        = public.core_file_prefix(organisation_id, entity_type, entity_id)
  );

-- Uploaders may only flip their own pending row to ready.
CREATE POLICY "core files: uploader marks ready"
  ON public.core_files FOR UPDATE TO authenticated
  USING (uploaded_by = auth.uid() AND status = 'pending')
  WITH CHECK (uploaded_by = auth.uid() AND status = 'ready');

REVOKE ALL ON public.core_files FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.core_files TO authenticated;
GRANT UPDATE (status) ON public.core_files TO authenticated;

-- core_audit_row_change takes a fixed module; files carry their own module,
-- so audit from the row instead.
CREATE OR REPLACE FUNCTION public.core_files_audit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $$
BEGIN
  PERFORM core_write_audit(
    NEW.module, NEW.organisation_id, 'core_files', NEW.id::text,
    CASE WHEN TG_OP = 'INSERT' THEN 'create' ELSE 'update' END,
    jsonb_build_object('entity_type', NEW.entity_type, 'entity_id', NEW.entity_id,
                       'file_name', NEW.file_name, 'status', NEW.status)
  );
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS core_files_audit ON public.core_files;
CREATE TRIGGER core_files_audit
  AFTER INSERT OR UPDATE ON public.core_files
  FOR EACH ROW EXECUTE FUNCTION public.core_files_audit();

-- Storage policies for the three module buckets ------------------------------
CREATE POLICY "core files: read objects the user may see"
  ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id IN ('repropulse-files', 'scorecard-files', 'ssc-files')
    AND EXISTS (
      SELECT 1 FROM public.core_files f
      WHERE f.storage_path = storage.objects.name
        AND public.core_module_bucket(f.module) = storage.objects.bucket_id
        AND (f.uploaded_by = auth.uid()
             OR public.core_file_access(f.module, f.organisation_id, f.entity_type, f.entity_id))
    )
  );

CREATE POLICY "core files: upload only to a path just registered by the uploader"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id IN ('repropulse-files', 'scorecard-files', 'ssc-files')
    AND EXISTS (
      SELECT 1 FROM public.core_files f
      WHERE f.storage_path = storage.objects.name
        AND public.core_module_bucket(f.module) = storage.objects.bucket_id
        AND f.uploaded_by = auth.uid()
        AND f.status = 'pending'
    )
  );
