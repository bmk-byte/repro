// Languages for the Sawa Sawa screens. English is the source and the
// fallback: any string missing from a translation shows in English.
//
// To add a language (e.g. Luganda):
//   1. Copy src/i18n/locales/sawasawa.en.json to sawasawa.lg.json and
//      translate the values (keep the keys and the {{placeholders}}). A
//      partial file is fine: missing strings fall back to English.
//   2. Set its status below to 'partial' or 'complete'. The file is picked
//      up automatically (src/sawasawa/i18n.ts).
//   3. To let people choose it, add the code to AppLanguage in
//      src/lib/languagePreference.ts and to the language menu. Until then
//      it can be tested with localStorage 'repropulse:language'.
//   4. npm test runs src/test/sscI18n.test.ts, which checks the keys and
//      placeholders of every Sawa Sawa language file.

export interface SawasawaLanguage {
  code: string;
  name: string;
  status: 'complete' | 'partial' | 'planned';
}

export const SAWASAWA_LANGUAGES: SawasawaLanguage[] = [
  { code: 'en', name: 'English', status: 'complete' },
  { code: 'fr', name: 'Français', status: 'complete' },
  // Planned for scale-up; no translation yet.
  { code: 'lg', name: 'Luganda', status: 'planned' },
  { code: 'ny', name: 'Chichewa', status: 'planned' },
  { code: 'sn', name: 'chiShona', status: 'planned' },
];
