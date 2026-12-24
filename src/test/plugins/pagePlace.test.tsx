/**
 * Where the pages of the section stand when they open. They scroll inside the
 * layout's <main>, which the router leaves as it is: from far down the list a
 * plugin's page opened in its middle, its name and state out of sight.
 */
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import PluginDetailPage from '@/pages/app/PluginDetailPage';
import PluginsPage from '@/pages/app/PluginsPage';
import type { PluginPanelProps } from '@/features/plugins/panel';
import { isPluginConnected } from '../../../shared/plugins/state';
import { api, browser, fakeFetch, plugin, renderPages, TRANSLATIONS } from './pluginsPages';

vi.mock('@/hooks/useWorkspace', () => ({ useActiveWorkspace: () => ({ workspace: { id: 'ws-1', slug: 'acme' } }) }));
vi.mock('@/hooks/useEdition', () => ({ useEdition: () => ({ edition: 'iran' }) }));
vi.mock('@/lib/toast', () => ({ toast: { success: () => {}, error: () => {} } }));
vi.mock('@/features/plugins/messaging/MessagingPanel', () => ({
  MessagingPanel: ({ plugin: item, onChanged }: PluginPanelProps) => (
    <button
      type="button"
      onClick={() => {
        api.plugins = [plugin(item.id, isPluginConnected(item.state) ? 'setup' : 'active')];
        void onChanged();
      }}
    >
      the other way
    </button>
  ),
}));

const text = TRANSLATIONS.en.plugins;
const main = () => screen.getByRole('main');
const heading = (name: string) => screen.findByRole('heading', { level: 1, name });
const openCard = async (name: string) => {
  fireEvent.click(await screen.findByRole('link', { name }));
  await heading(name);
};

beforeEach(() => {
  Object.assign(api, { plugins: [plugin('telegram', 'active'), plugin('whmcs', 'active')], logs: [], writes: [], refuse: {} });
  vi.stubGlobal('fetch', vi.fn(fakeFetch));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('between the list and a plugin', () => {
  beforeEach(async () => {
    renderPages('/acme/plugins', { list: <PluginsPage />, detail: <PluginDetailPage /> });
    await screen.findByRole('link', { name: 'WHMCS' });
  });

  it('opens a plugin at its top, and the list again where it was left', async () => {
    main().scrollTop = 900;
    await openCard('WHMCS');
    expect(main().scrollTop).toBe(0);

    main().scrollTop = 300;
    fireEvent.click(screen.getByRole('link', { name: text.page.back }));
    await heading(text.title);
    expect(main().scrollTop).toBe(900);

    main().scrollTop = 700;
    await openCard('Telegram');
    main().scrollTop = 300;
    act(() => browser.go(-1));
    await heading(text.title);
    expect(main().scrollTop).toBe(700);
  });

  it('opens the list at its top for whoever comes from the menu', async () => {
    main().scrollTop = 900;
    await openCard('WHMCS');
    main().scrollTop = 300;
    act(() => browser.go('/acme/plugins'));
    await heading(text.title);
    expect(main().scrollTop).toBe(0);
  });
});

it.each(['setup', 'active'] as const)('shows the page from its top once a plugin in the state "%s" is connected or disconnected', async (state) => {
  api.plugins = [plugin('telegram', state)];
  renderPages('/acme/plugins/telegram', { detail: <PluginDetailPage /> });
  const button = await screen.findByRole('button', { name: 'the other way' });
  expect(document.activeElement).toBe(document.body);

  main().scrollTop = 800;
  fireEvent.click(button);
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1 })));
  expect(main().scrollTop).toBe(0);
});
