/**
 * The Plugins section's texts in English, by area. Mounted as `plugins`
 * in src/i18n/locales/en.ts, beside the Super Admin's own keys there
 * (`runtime`, `admin`). The long set-up guides are not here: they are loaded
 * with a plugin's page only (src/features/plugins/guides).
 */
import { pluginsShellEn } from './en/shell';
import { pluginsChannelsEn } from './en/channels';
import { pluginsMailEn } from './en/mail';
import { pluginsStoresEn } from './en/stores';
import { pluginsErrorsEn } from './en/errors';

export { commerceAuthorizeEn } from './en/stores';

/** The plugins still to come, by the names people know them by (Messenger's is with the texts of the messengers). */
const upcomingEn = {
  slack: { name: 'Slack' },
  discord: { name: 'Discord' },
  sms: { name: 'SMS' },
  shopify: { name: 'Shopify' },
  hubspot: { name: 'HubSpot' },
  webhooks: { name: 'Webhooks' },
};

export const pluginsEn = {
  ...upcomingEn,
  ...pluginsShellEn,
  ...pluginsChannelsEn,
  ...pluginsMailEn,
  ...pluginsStoresEn,
  errors: pluginsErrorsEn,
};
