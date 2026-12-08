// Registers the 'sawasawa' translation namespace when the module loads, so
// the rest of the app does not carry these strings.
import i18n from '../i18n';
import en from '../i18n/locales/sawasawa.en.json';
import fr from '../i18n/locales/sawasawa.fr.json';

if (!i18n.hasResourceBundle('en', 'sawasawa')) {
  i18n.addResourceBundle('en', 'sawasawa', en);
  i18n.addResourceBundle('fr', 'sawasawa', fr);
}

export default i18n;
