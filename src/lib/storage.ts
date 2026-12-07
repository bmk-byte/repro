import { supabase } from './supabase';
import { reportError } from './errorReporting';

const SIGNED_URL_EXPIRY = 3600;

interface ParsedStorageUrl {
  /** 'sign' for a signed URL, 'public' for a public-bucket URL. */
  access: 'sign' | 'public' | 'authenticated';
  bucket: string;
  path: string;
}

/**
 * Splits a Supabase Storage URL into bucket and object path. Those URLs look
 * like `/storage/v1/object/sign/<bucket>/<path>?token=...` or
 * `/storage/v1/object/public/<bucket>/<path>`. This used to take the segment
 * after `/object/` as the bucket, so it read `sign` or `public`, and every
 * refresh of an expired stored link failed.
 */
export function parseStorageUrl(url: string): ParsedStorageUrl | null {
  try {
    const parsed = new URL(url);
    const match = parsed.pathname.match(/\/storage\/v1\/object\/(sign|public|authenticated)\/([^/]+)\/(.+)$/);
    if (!match) return null;
    const [, access, bucket, path] = match;
    return { access: access as ParsedStorageUrl['access'], bucket, path: decodeURIComponent(path) };
  } catch {
    return null;
  }
}

export async function getFreshFileUrl(fileUrl: string): Promise<string> {
  if (!fileUrl) return fileUrl;

  const parsed = parseStorageUrl(fileUrl);
  // Public-bucket URLs never expire, so there is nothing to refresh.
  if (!parsed || parsed.access === 'public') return fileUrl;

  const { data, error } = await supabase.storage
    .from(parsed.bucket)
    .createSignedUrl(parsed.path, SIGNED_URL_EXPIRY);

  if (error || !data?.signedUrl) {
    reportError(error ?? new Error('createSignedUrl returned no signedUrl'), {
      bucket: parsed.bucket,
      path: parsed.path,
      category: 'RELIABILITY',
    });
    throw error ?? new Error('Failed to refresh file URL');
  }

  return data.signedUrl;
}
