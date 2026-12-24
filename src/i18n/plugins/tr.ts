/**
 * The Plugins section's texts in Turkish, by area. Mounted as `plugins`
 * in src/i18n/locales/tr.ts, beside the Super Admin's own keys there
 * (`runtime`, `admin`). The long set-up guides are not here: they are loaded
 * with a plugin's page only (src/features/plugins/guides).
 */
import { pluginsShellTr } from './tr/shell';
import { pluginsChannelsTr } from './tr/channels';
import { pluginsMailTr } from './tr/mail';
import { pluginsStoresTr } from './tr/stores';
import { pluginsErrorsTr } from './tr/errors';

export { commerceAuthorizeTr } from './tr/stores';

export const pluginsTr = {
  ...pluginsShellTr,
  ...pluginsChannelsTr,
  ...pluginsMailTr,
  ...pluginsStoresTr,
  errors: pluginsErrorsTr,
};
