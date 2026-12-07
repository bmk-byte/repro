// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';

/**
 * Survivor identity lives in the `ssc_private` schema and is reachable only
 * through the `ssc-survivor` Edge Function (Phase 2). No code outside the
 * Sawa Sawa module may name either, so RePropulse or Scorecard code cannot
 * reach survivor data even by mistake.
 */

const root = resolve(__dirname, '../..');
const FORBIDDEN = [/ssc_private/, /ssc-survivor/, /ssc_survivor/];

// Where Sawa Sawa code is allowed to live.
const ALLOWED = [
  'src/sawasawa/',
  'supabase/functions/ssc-',
  'supabase/functions/_shared/ssc/',
  'supabase/migrations/',
  'supabase/tests/',
  'src/test/db/',
  'src/test/moduleIsolation.test.ts',
];

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (name === 'node_modules' || name.startsWith('.')) return [];
    return statSync(full).isDirectory() ? walk(full) : [full];
  });
}

const files = [...walk(join(root, 'src')), ...walk(join(root, 'supabase/functions'))]
  .filter((f) => /\.(ts|tsx|js|jsx|json)$/.test(f))
  .map((f) => relative(root, f).split(sep).join('/'));

describe('module isolation', () => {
  it('scans the app and Edge Function source', () => {
    expect(files.length).toBeGreaterThan(50);
  });

  it('keeps survivor data references inside the Sawa Sawa module', () => {
    const offenders = files
      .filter((f) => !ALLOWED.some((a) => f.startsWith(a)))
      .filter((f) => {
        const text = readFileSync(join(root, f), 'utf8');
        return FORBIDDEN.some((re) => re.test(text));
      });
    expect(offenders).toEqual([]);
  });

  it('keeps RePropulse and Scorecard code from importing Sawa Sawa code', () => {
    const offenders = files
      .filter((f) => f.startsWith('src/') && !f.startsWith('src/sawasawa/') && !f.startsWith('src/test/'))
      .filter((f) => f !== 'src/App.tsx') // mounts the module's lazy entry point only
      .filter((f) => /from ['"][^'"]*\/sawasawa\//.test(readFileSync(join(root, f), 'utf8')));
    expect(offenders).toEqual([]);
  });
});
