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

/** The plugins still to come, by the names people know them by (Messenger's is with the texts of the messengers). */
const upcomingFa = {
  slack: { name: 'اسلک' },
  discord: { name: 'دیسکورد' },
  sms: { name: 'پیامک' },
  shopify: { name: 'شاپیفای' },
  hubspot: { name: 'هاب‌اسپات' },
  webhooks: { name: 'وب‌هوک‌ها' },
};

export const pluginsFa = {
  ...upcomingFa,
  ...pluginsShellFa,
  ...pluginsChannelsFa,
  ...pluginsMailFa,
  ...pluginsStoresFa,
  errors: pluginsErrorsFa,
};
