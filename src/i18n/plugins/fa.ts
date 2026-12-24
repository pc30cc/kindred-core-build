/**
 * The Plugins section's texts in Persian, by area. Mounted as `plugins`
 * in src/i18n/locales/fa.ts, beside the Super Admin's own keys there
 * (`runtime`, `admin`). The long set-up guides are not here: they are loaded
 * with a plugin's page only (src/features/plugins/guides).
 */
import { pluginsShellFa } from './fa/shell';
import { pluginsChannelsFa } from './fa/channels';
import { pluginsMailFa } from './fa/mail';
import { pluginsStoresFa } from './fa/stores';
import { pluginsErrorsFa } from './fa/errors';

export { commerceAuthorizeFa } from './fa/stores';

export const pluginsFa = {
  ...pluginsShellFa,
  ...pluginsChannelsFa,
  ...pluginsMailFa,
  ...pluginsStoresFa,
  errors: pluginsErrorsFa,
};
