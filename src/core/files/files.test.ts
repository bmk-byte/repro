import { describe, it, expect, vi } from 'vitest';
import { buildStoragePath, checkAttachment } from './files';

vi.mock('../../lib/supabase', () => ({ supabase: {} }));

const target = { module: 'sawasawa' as const, organisationId: 'org-1', entityType: 'meeting', entityId: 'abc-123' };

describe('buildStoragePath', () => {
  it('builds the shape the database requires, with a random name', () => {
    expect(buildStoragePath(target, 'Minutes June.PDF', 'u-1')).toBe('org-1/meeting/abc-123/u-1.pdf');
    expect(buildStoragePath({ ...target, organisationId: null }, 'a.docx', 'u-2')).toBe('global/meeting/abc-123/u-2.docx');
  });

  it('never lets a file name or id change the folder', () => {
    expect(buildStoragePath(target, '../../etc/passwd', 'u-3')).toBe('org-1/meeting/abc-123/u-3.bin');
    expect(() => buildStoragePath({ ...target, entityId: '../x' }, 'a.pdf')).toThrow(/entity id/);
    expect(() => buildStoragePath({ ...target, entityId: '%' }, 'a.pdf')).toThrow(/entity id/);
    expect(() => buildStoragePath({ ...target, entityType: 'Bad Type' }, 'a.pdf')).toThrow(/entity type/);
  });
});

describe('checkAttachment', () => {
  const file = (name: string, type: string, size = 100) => {
    const f = new File(['x'], name, { type });
    Object.defineProperty(f, 'size', { value: size });
    return f;
  };

  it('accepts the allowed types', () => {
    expect(checkAttachment(file('a.pdf', 'application/pdf'))).toBeNull();
    expect(checkAttachment(file('a.png', 'image/png'))).toBeNull();
  });

  it('rejects other types and large files', () => {
    expect(checkAttachment(file('a.exe', 'application/x-msdownload'))).toBe('badType');
    expect(checkAttachment(file('a.pdf', 'text/html'))).toBe('badType');
    expect(checkAttachment(file('a.pdf', 'application/pdf', 11 * 1024 * 1024))).toBe('tooLarge');
  });
});
