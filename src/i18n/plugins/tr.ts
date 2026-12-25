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

/** The plugins still to come, by the names people know them by (Messenger's is with the texts of the messengers). */
const upcomingTr = {
  slack: { name: 'Slack' },
  discord: { name: 'Discord' },
  sms: { name: 'SMS' },
  shopify: { name: 'Shopify' },
  hubspot: { name: 'HubSpot' },
  webhooks: { name: 'Webhook’lar' },
};

export const pluginsTr = {
  ...upcomingTr,
  ...pluginsShellTr,
  ...pluginsChannelsTr,
  ...pluginsMailTr,
  ...pluginsStoresTr,
  errors: pluginsErrorsTr,
};
