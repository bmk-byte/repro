// Field-level encryption for survivor identity (brief §2.3).
//
// AES-256-GCM through WebCrypto. The key (SSC_FIELD_KEY, 32 random bytes,
// base64) is an Edge Function secret: it never reaches the database, the
// browser or the logs. The database stores only "v1:<iv>:<ciphertext>".
//
// The pseudonym is bound in as additional authenticated data, so a
// ciphertext copied onto another survivor's row fails to decrypt rather than
// showing the wrong person's name.
//
// The "v1" prefix names the key version, so the key can be rotated
// (docs/security/sawasawa-review.md): a key ring holds the current key,
// which encrypts everything new, and optionally the previous one, which is
// only used to read rows written before the rotation.
//
// Pure WebCrypto: runs in Deno and in Node (tested by
// src/test/sscFieldCrypto.test.ts).

const VERSION = 'v1';
const IV_BYTES = 12;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

function toBase64(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

function fromBase64(text: string): Uint8Array<ArrayBuffer> {
  const s = atob(text);
  const out = new Uint8Array(new ArrayBuffer(s.length));
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

export class FieldCryptoError extends Error {}

/** Imports the base64 key. Refuses anything but exactly 32 bytes. */
export async function importFieldKey(base64Key: string | undefined): Promise<CryptoKey> {
  if (!base64Key) throw new FieldCryptoError('SSC_FIELD_KEY is not configured');
  let raw: Uint8Array<ArrayBuffer>;
  try {
    raw = fromBase64(base64Key.trim());
  } catch {
    throw new FieldCryptoError('SSC_FIELD_KEY is not valid base64');
  }
  if (raw.length !== 32) throw new FieldCryptoError('SSC_FIELD_KEY must be 32 bytes');
  return crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

export interface FieldKeyRing {
  /** Version written on everything encrypted now, e.g. "v2". */
  current: string;
  keys: Map<string, CryptoKey>;
}

/** A single key is the ring { v1: key }, as before rotation existed. */
export type FieldKey = CryptoKey | FieldKeyRing;

const VERSION_PATTERN = /^v[1-9]\d{0,2}$/;

const asRing = (key: FieldKey): FieldKeyRing =>
  'keys' in key ? key : { current: VERSION, keys: new Map([[VERSION, key]]) };

/**
 * Reads the key ring from the function secrets:
 *   SSC_FIELD_KEY                    current key (required)
 *   SSC_FIELD_KEY_VERSION            its version, default v1
 *   SSC_FIELD_KEY_PREVIOUS           the key before the last rotation (optional)
 *   SSC_FIELD_KEY_PREVIOUS_VERSION   its version (required with the key)
 */
export async function importFieldKeyRing(env: (name: string) => string | undefined): Promise<FieldKeyRing> {
  const current = env('SSC_FIELD_KEY_VERSION')?.trim() || VERSION;
  if (!VERSION_PATTERN.test(current)) throw new FieldCryptoError('SSC_FIELD_KEY_VERSION must look like v1, v2, ...');
  const keys = new Map([[current, await importFieldKey(env('SSC_FIELD_KEY'))]]);
  const previous = env('SSC_FIELD_KEY_PREVIOUS');
  if (previous) {
    const version = env('SSC_FIELD_KEY_PREVIOUS_VERSION')?.trim() ?? '';
    if (!VERSION_PATTERN.test(version) || version === current) {
      throw new FieldCryptoError('SSC_FIELD_KEY_PREVIOUS_VERSION must be set, look like v1, and differ from the current version');
    }
    keys.set(version, await importFieldKey(previous));
  }
  return { current, keys };
}

/** The version new values are written with. */
export function currentVersion(key: FieldKey): string {
  return asRing(key).current;
}

/** True if the stored value was written with an older key and should be re-encrypted. */
export function isOldVersion(key: FieldKey, stored: string): boolean {
  return stored.split(':')[0] !== asRing(key).current;
}

export async function encryptField(fieldKey: FieldKey, plaintext: string, pseudonym: string): Promise<string> {
  const ring = asRing(fieldKey);
  const key = ring.keys.get(ring.current)!;
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const ct = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: encoder.encode(pseudonym) },
      key,
      encoder.encode(plaintext)
    )
  );
  return `${ring.current}:${toBase64(iv)}:${toBase64(ct)}`;
}

export async function decryptField(fieldKey: FieldKey, stored: string, pseudonym: string): Promise<string> {
  const parts = stored.split(':');
  const key = parts.length === 3 ? asRing(fieldKey).keys.get(parts[0]) : undefined;
  if (!key) throw new FieldCryptoError('Unknown ciphertext format or key version');
  try {
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: fromBase64(parts[1]), additionalData: encoder.encode(pseudonym) },
      key,
      fromBase64(parts[2])
    );
    return decoder.decode(plain);
  } catch {
    // Wrong key, tampered data or a ciphertext from another survivor.
    throw new FieldCryptoError('Could not decrypt');
  }
}
