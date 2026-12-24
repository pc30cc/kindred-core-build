/**
 * The mailbox plugins, Gmail first (the one the Email Inbox opens with), and
 * the name each one's mailbox has on the Email and sign-in routes.
 */
import type { EmailMailbox } from '@/lib/emailInbox-api';
import type { PluginCatalogItem } from '@/lib/plugins-api';

const MAIL_PLUGINS = [
  { id: 'gmail', mailbox: 'gmail' },
  { id: 'yahoomail', mailbox: 'yahoo' },
] as const satisfies readonly { id: string; mailbox: EmailMailbox }[];

export const mailPluginOf = (pluginId: string) => MAIL_PLUGINS.find(({ id }) => id === pluginId)!;

/** The plugin a sign-in or a mailbox belongs to (`yahoo` is `yahoomail`'s). */
export const pluginIdOfMailbox = (mailbox: string): string => MAIL_PLUGINS.find((mail) => mail.mailbox === mailbox)?.id ?? mailbox;

/** The mailbox plugins of the catalogue, Gmail first. */
export function mailPluginsIn(plugins: readonly PluginCatalogItem[]): PluginCatalogItem[] {
  return MAIL_PLUGINS.flatMap(({ id }) => plugins.filter((plugin) => plugin.id === id));
}

/**
 * What is wrong with a connected mailbox, or worth knowing while it is read
 * and answered from all the same (its new email comes late): an error code,
 * null when there is neither.
 */
export function mailboxTroubleOf({ state, accounts: [account] }: PluginCatalogItem): string | null {
  if (state === 'attention') return account?.problem ?? null;
  return state === 'active' ? account?.warning ?? null : null;
}

export interface OpenMailbox {
  mailbox: EmailMailbox;
  account: string;
}

/** The mailboxes that can be read and answered from now, Gmail first. */
export function openMailboxesIn(plugins: readonly PluginCatalogItem[]): OpenMailbox[] {
  return mailPluginsIn(plugins).flatMap(({ id, state, accounts }) => {
    const account = state === 'active' ? accounts[0]?.label : null;
    return account ? [{ mailbox: mailPluginOf(id).mailbox, account }] : [];
  });
}
