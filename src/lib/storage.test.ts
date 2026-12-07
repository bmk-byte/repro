import { describe, it, expect, vi, beforeEach } from 'vitest';

const { createSignedUrl, from } = vi.hoisted(() => {
  const createSignedUrl = vi.fn();
  return { createSignedUrl, from: vi.fn(() => ({ createSignedUrl })) };
});
vi.mock('./supabase', () => ({ supabase: { storage: { from } } }));
vi.mock('./errorReporting', () => ({ reportError: vi.fn() }));

import { parseStorageUrl, getFreshFileUrl } from './storage';

const HOST = 'https://project.supabase.co/storage/v1/object';

describe('parseStorageUrl', () => {
  it('reads the bucket from a signed URL, not the word "sign"', () => {
    expect(parseStorageUrl(`${HOST}/sign/case-documents/abc/My%20file.pdf?token=xyz`)).toEqual({
      access: 'sign',
      bucket: 'case-documents',
      path: 'abc/My file.pdf',
    });
  });

  it('reads the bucket from a public URL', () => {
    expect(parseStorageUrl(`${HOST}/public/laws/uganda/act.pdf`)).toMatchObject({ access: 'public', bucket: 'laws', path: 'uganda/act.pdf' });
  });

  it('returns null for anything that is not a storage object URL', () => {
    expect(parseStorageUrl('https://example.org/file.pdf')).toBeNull();
    expect(parseStorageUrl('not a url')).toBeNull();
  });
});

describe('getFreshFileUrl', () => {
  beforeEach(() => {
    createSignedUrl.mockReset();
    from.mockClear();
  });

  it('re-signs an expired signed URL in its real bucket', async () => {
    createSignedUrl.mockResolvedValue({ data: { signedUrl: 'https://fresh' }, error: null });
    await expect(getFreshFileUrl(`${HOST}/sign/judgments/2026/ruling.pdf?token=old`)).resolves.toBe('https://fresh');
    expect(from).toHaveBeenCalledWith('judgments');
    expect(createSignedUrl).toHaveBeenCalledWith('2026/ruling.pdf', 3600);
  });

  it('leaves public-bucket URLs alone', async () => {
    const url = `${HOST}/public/resources/guide.pdf`;
    await expect(getFreshFileUrl(url)).resolves.toBe(url);
    expect(from).not.toHaveBeenCalled();
  });
});
