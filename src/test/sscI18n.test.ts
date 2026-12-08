// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { QUEUEABLE_KINDS } from '../sawasawa/offline/queue';
import { SAWASAWA_LANGUAGES } from '../sawasawa/languages';

/**
 * Sawa Sawa string audit: every language file matches English key for key
 * and placeholder for placeholder, and every key the screens use exists.
 * Adding a language (Luganda, Chichewa, Shona) is adding a file; this test
 * then checks it too (a partial file is allowed: missing strings fall back
 * to English).
 */

const root = resolve(__dirname, '../..');
const localesDir = join(root, 'src/i18n/locales');
type Tree = { [k: string]: string | Tree };

const load = (lang: string) => JSON.parse(readFileSync(join(localesDir, `sawasawa.${lang}.json`), 'utf8')) as Tree;

function flatten(tree: Tree, prefix = ''): Map<string, string> {
  const out = new Map<string, string>();
  for (const [k, v] of Object.entries(tree)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (typeof v === 'string') out.set(key, v);
    else for (const [kk, vv] of flatten(v, key)) out.set(kk, vv);
  }
  return out;
}

const placeholders = (s: string) => [...s.matchAll(/{{\s*(\w+)\s*}}/g)].map((m) => m[1]).sort();

const languages = readdirSync(localesDir)
  .map((f) => /^sawasawa\.([a-z]{2,3}(?:-[A-Za-z]{2})?)\.json$/.exec(f)?.[1])
  .filter((l): l is string => !!l);

const en = flatten(load('en'));

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? sourceFiles(p) : /\.(tsx?|ts)$/.test(f) ? [p] : [];
  });
}

describe('Sawa Sawa translations', () => {
  it('has English and French, and a registry entry for every language file', () => {
    expect(languages).toEqual(expect.arrayContaining(['en', 'fr']));
    for (const lang of languages) expect(SAWASAWA_LANGUAGES.map((l) => l.code)).toContain(lang);
  });

  it('keeps French complete: the same keys as English', () => {
    const fr = flatten(load('fr'));
    expect([...fr.keys()].filter((k) => !en.has(k))).toEqual([]);
    expect([...en.keys()].filter((k) => !fr.has(k))).toEqual([]);
  });

  it.each(languages.filter((l) => l !== 'en'))('%s: only known keys, same placeholders, nothing empty', (lang) => {
    const tr = flatten(load(lang));
    const unknown = [...tr.keys()].filter((k) => !en.has(k));
    expect(unknown).toEqual([]);
    const mismatched = [...tr].filter(([k, v]) => v.trim() === '' || placeholders(v).join() !== placeholders(en.get(k)!).join());
    expect(mismatched.map(([k]) => k)).toEqual([]);
  });

  it('has an English string for every key the screens use', () => {
    const missing: string[] = [];
    for (const file of sourceFiles(join(root, 'src/sawasawa'))) {
      const code = readFileSync(file, 'utf8');
      for (const m of code.matchAll(/\bt\(\s*'([a-zA-Z][\w.]*)'/g)) {
        const key = m[1];
        if (!en.has(key) && !en.has(`${key}_other`)) missing.push(`${file.slice(root.length + 1)}: ${key}`);
      }
      // t(`family.${x}`): the family must exist.
      for (const m of code.matchAll(/\bt\(\s*`([a-zA-Z][\w.]*)\.\$\{/g)) {
        if (![...en.keys()].some((k) => k.startsWith(`${m[1]}.`))) missing.push(`${file.slice(root.length + 1)}: ${m[1]}.*`);
      }
    }
    expect(missing).toEqual([]);
  });

  it('names every kind of offline entry', () => {
    for (const kind of QUEUEABLE_KINDS) expect(en.has(`offline.kinds.${kind}`)).toBe(true);
  });
});
