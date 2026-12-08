// Registers the 'sawasawa' translation namespace when the module loads, so
// the rest of the app does not carry these strings. Every
// src/i18n/locales/sawasawa.<language>.json file is registered, so adding a
// language is adding a file (see languages.ts).
import i18n from '../i18n';

const bundles = import.meta.glob('../i18n/locales/sawasawa.*.json', { eager: true, import: 'default' }) as
  Record<string, Record<string, unknown>>;

for (const [path, bundle] of Object.entries(bundles)) {
  const language = /sawasawa\.([a-z]{2,3}(?:-[A-Za-z]{2})?)\.json$/.exec(path)?.[1];
  if (language && !i18n.hasResourceBundle(language, 'sawasawa')) {
    i18n.addResourceBundle(language, 'sawasawa', bundle);
  }
}

export default i18n;
