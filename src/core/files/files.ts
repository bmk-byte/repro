// Attachments on any record (core_files + the module buckets). The database
// and Storage enforce every rule below again; these checks only give users a
// clear message before uploading.

import { supabase } from '../../lib/supabase';
import { safeFileExtension, validateFileType, validateFileSize } from '../../lib/sanitize';
import type { ModuleKey } from '../access/moduleRoles';

export const MODULE_BUCKETS: Record<ModuleKey, string> = {
  repropulse: 'repropulse-files',
  scorecard: 'scorecard-files',
  sawasawa: 'ssc-files',
};

// Mirrors core_settings 'files.allowed_mime_types' and the bucket settings.
export const ALLOWED_EXTENSIONS = ['pdf', 'jpg', 'jpeg', 'png', 'webp', 'docx', 'xlsx'];
export const ALLOWED_MIME_TYPES = [
  'application/pdf',
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
];
export const MAX_FILE_MB = 10;

/** Signed download links last one minute. */
export const SIGNED_URL_SECONDS = 60;

export interface AttachmentTarget {
  module: ModuleKey;
  organisationId: string | null;
  entityType: string;
  entityId: string;
}

export interface CoreFile {
  id: string;
  file_name: string;
  mime_type: string;
  size: number;
  storage_path: string;
  uploaded_at: string;
}

export type AttachmentProblem = 'badType' | 'tooLarge' | null;

export function checkAttachment(file: File): AttachmentProblem {
  if (!validateFileType(file, ALLOWED_EXTENSIONS, ALLOWED_MIME_TYPES)) return 'badType';
  if (!validateFileSize(file, MAX_FILE_MB)) return 'tooLarge';
  return null;
}

const ENTITY_TYPE = /^[a-z][a-z0-9_]{0,62}$/;
const ENTITY_ID = /^[A-Za-z0-9-]{1,100}$/;

/**
 * `<org or 'global'>/<entity type>/<entity id>/<random uuid>.<ext>`: the
 * shape the core_files insert policy requires. The random name means paths
 * cannot be guessed and never contain the user's file name.
 */
export function buildStoragePath(target: AttachmentTarget, fileName: string, uuid: string = crypto.randomUUID()): string {
  if (!ENTITY_TYPE.test(target.entityType)) throw new Error(`Invalid entity type: ${target.entityType}`);
  if (!ENTITY_ID.test(target.entityId)) throw new Error(`Invalid entity id: ${target.entityId}`);
  return `${target.organisationId ?? 'global'}/${target.entityType}/${target.entityId}/${uuid}.${safeFileExtension(fileName)}`;
}

export async function listAttachments(target: AttachmentTarget): Promise<CoreFile[]> {
  const { data, error } = await supabase
    .from('core_files')
    .select('id, file_name, mime_type, size, storage_path, uploaded_at')
    .eq('module', target.module)
    .eq('entity_type', target.entityType)
    .eq('entity_id', target.entityId)
    .eq('status', 'ready')
    .order('uploaded_at', { ascending: false });
  if (error) throw error;
  return (data ?? []) as CoreFile[];
}

/** Registers the file, uploads it, then marks it ready. */
export async function uploadAttachment(target: AttachmentTarget, file: File): Promise<void> {
  const path = buildStoragePath(target, file.name);
  const { error: rowError } = await supabase.from('core_files').insert({
    module: target.module,
    organisation_id: target.organisationId,
    entity_type: target.entityType,
    entity_id: target.entityId,
    file_name: file.name.slice(0, 255),
    mime_type: file.type,
    size: file.size,
    storage_path: path,
  });
  if (rowError) throw rowError;

  const { error: uploadError } = await supabase.storage
    .from(MODULE_BUCKETS[target.module])
    .upload(path, file, { contentType: file.type, upsert: false });
  if (uploadError) throw uploadError; // the row stays 'pending' and is never listed

  const { error: readyError } = await supabase.from('core_files').update({ status: 'ready' }).eq('storage_path', path);
  if (readyError) throw readyError;
}

/** A one-minute link. Storage refuses it unless the user may see the record. */
export async function attachmentUrl(module: ModuleKey, file: CoreFile): Promise<string> {
  const { data, error } = await supabase.storage
    .from(MODULE_BUCKETS[module])
    .createSignedUrl(file.storage_path, SIGNED_URL_SECONDS, { download: file.file_name });
  if (error || !data) throw error ?? new Error('No signed URL returned');
  return data.signedUrl;
}
