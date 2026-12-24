/** One section of a messenger's panel over a small server, for the tests of ours that only look at one request. */
import type { PluginPanelSection } from '@/features/plugins/panel';
import { canSetUp } from '@/features/plugins/panel';
import { MessagingPanel } from '@/features/plugins/messaging/MessagingPanel';
import type { Locale } from '@/i18n/config';
import type { TelegramStatus } from '@/lib/plugins-api';
import type { BotProviderId } from '../../../shared/channels/botProviders';
import type { PluginState } from '../../../shared/plugins/state';
import { plugin, renderPages, TRANSLATIONS, WS } from './pluginsPages';

/** The word as the page shows it for this messenger. */
export const said = (text: string, id: BotProviderId, locale: Locale = 'en') =>
  text.split('{{provider}}').join(TRANSLATIONS[locale].plugins[id].name);

export interface Reply { status: number; body: unknown }
export const response = ({ status, body }: Reply) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

/** `status` answers the panel's own read; `other` everything else it asks or sends. */
export const messengerFetch = (status: () => TelegramStatus, other: (path: string, init?: RequestInit) => Reply) =>
  async (input: RequestInfo | URL, init?: RequestInit) => {
    const { pathname } = new URL(String(input), 'http://localhost');
    return response(pathname.endsWith('/status') ? { status: 200, body: status() } : other(pathname, init));
  };

export function openPanel(id: BotProviderId, state: PluginState, section: PluginPanelSection = 'setup', locale: Locale = 'en') {
  const item = plugin(id, state);
  return renderPages(`/acme/plugins/${id}`, {
    detail: <MessagingPanel workspaceId={WS} plugin={item} section={section} canSetUp={canSetUp(item)} finishing={false} onChanged={async () => {}} />,
  }, locale);
}

/** A field by its label, which also says "(optional)". */
export const labelled = (label: string) => (name: string) => name === label || name.startsWith(`${label} (`) || name.startsWith(`${label}(`);
