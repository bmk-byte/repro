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
// The "v1" prefix names the key version, so the key can be rotated later
// (docs/security: re-encrypt rows to v2, then retire v1).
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

export async function encryptField(key: CryptoKey, plaintext: string, pseudonym: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const ct = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: encoder.encode(pseudonym) },
      key,
      encoder.encode(plaintext)
    )
  );
  return `${VERSION}:${toBase64(iv)}:${toBase64(ct)}`;
}

export async function decryptField(key: CryptoKey, stored: string, pseudonym: string): Promise<string> {
  const parts = stored.split(':');
  if (parts.length !== 3 || parts[0] !== VERSION) throw new FieldCryptoError('Unknown ciphertext format');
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
