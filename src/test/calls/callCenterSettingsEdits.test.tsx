/**
 * Call Center → Settings while its row is read again: a photo, the owner's
 * switch in the masthead, another admin's save or this page's own save never
 * drop what is being edited, and a save sends only what was changed here.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';
import type { CallCenterWorkspaceSettings } from '@/lib/call-center-api';
import { hasUnsavedChanges } from '@/features/unsaved/unsavedChanges';

type Row = Record<string, unknown>;
const h = vi.hoisted(() => ({
  row: {} as Record<string, unknown>,
  puts: [] as Record<string, unknown>[],
  /** Holds a save until it is let go. */
  gate: null as Promise<void> | null,
}));

// Its own test: src/test/contentTranslation/translateLink.test.tsx.
vi.mock('@/features/contentTranslation/TranslateLink', () => ({ TranslateLink: () => null }));
vi.mock('@/lib/call-center-api', async (original) => {
  const real = await original<typeof import('@/lib/call-center-api')>();
  return {
    ...real,
    callCenterApi: {
      ...real.callCenterApi,
      getSettings: async () => ({
        settings: { ...h.row }, effective: {}, recording: null,
        platform: { call_center_enabled: true, callback_requests_enabled: true, widget_available_locales: ['en'], widget_default_locale: 'en' },
      }),
      updateSettings: async (_ws: string, patch: Partial<CallCenterWorkspaceSettings>) => {
        h.puts.push(patch as Row);
        if (h.gate) await h.gate;
        h.row = { ...h.row, ...patch, updated_at: `t${h.puts.length}` };
        return { settings: h.row };
      },
      uploadAvatar: async () => {
        h.row = { ...h.row, avatar_url: 'https://cdn.test/a.png', updated_at: 'photo' };
        return { avatar_url: 'https://cdn.test/a.png' };
      },
      listPresence: async () => ({ presence: [] }),
    },
  };
});
vi.mock('@/hooks/useWorkspace', () => ({ useActiveWorkspace: () => ({ workspace: { id: 'ws-1', name: 'Nilufar' }, notFound: false }) }));
vi.mock('@/lib/workspace-departments-api', () => ({ listDepartments: async () => [] }));
vi.mock('@/hooks/usePlatformRegion', () => ({
  usePlatformRegion: () => ({ mode: 'multi', allowedLocales: ['en', 'fa', 'tr'], canSwitchLanguage: true, currency: 'USD' }),
}));
vi.mock('@/hooks/useEdition', () => ({
  useEdition: () => ({ edition: 'iran', isInternational: false, ready: true }),
  useKnownEdition: () => 'iran',
}));
vi.mock('@/hooks/use-toast', () => ({ toast: vi.fn() }));
vi.mock('@/hooks/useWidgetSettings', () => ({ useWidgetSettings: () => ({ data: null }) }));
vi.mock('@/hooks/useWorkspaceMembers', () => ({ useWorkspaceMembers: () => ({ data: [] }) }));

const SettingsPage = (await import('@/pages/app/call-center/SettingsPage')).default;

beforeAll(() => {
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };
});
// The whole page is drawn: that takes its time on a busy machine.
vi.setConfig({ testTimeout: 40_000 });
let qc: QueryClient;
beforeEach(() => {
  h.puts = [];
  h.gate = null;
  h.row = {
    id: 's1', workspace_id: 'ws-1', enabled: true, public_key: 'pk', allowed_domains: [], widget_position: 'right', widget_theme: {},
    widget_template_id: 'default', display_name: 'Support', avatar_url: null, voice_enabled: true, video_enabled: true,
    callback_enabled: true, pre_call_form_enabled: false, pre_call_form_schema: [], business_hours: {}, offline_behavior: 'show_callback',
    recording_enabled: false, recording_consent_required: false, operator_video_visible_to_visitor: true, routing_mode: 'broadcast',
    default_department_id: null, widget_default_locale: 'en', widget_enabled_locales: ['en'], widget_custom_texts: {},
    created_at: '', updated_at: 't0',
  };
});
afterEach(cleanup);

async function mount() {
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={qc}>
      <MemoryRouter><I18nProvider initialLocale="en" initialTranslations={en}><SettingsPage /></I18nProvider></MemoryRouter>
    </QueryClientProvider>,
  );
  await screen.findByDisplayValue('Support');
  return view.container;
}
const nameField = () => screen.getAllByPlaceholderText('Support')[0] as HTMLInputElement;
const type = (value: string) => fireEvent.change(nameField(), { target: { value } });
const saveButton = () => screen.queryByRole('button', { name: en.callCenter.common.saveChanges });
const stored = () => (qc.getQueryData(['call-center', 'settings', 'ws-1']) as { settings: Row }).settings;
/** Another admin (or the masthead) saved `change`, and the page reads the row again. */
async function changedElsewhere(change: Row) {
  h.row = { ...h.row, ...change };
  await act(() => qc.invalidateQueries({ queryKey: ['call-center', 'settings'] }));
}

describe('call center settings read again while they are edited', () => {
  it('uploading a photo keeps the unsaved changes', async () => {
    const page = await mount();
    type('My new desk');
    fireEvent.change(page.querySelector('input[type="file"]')!, { target: { files: [new File(['x'], 'a.png', { type: 'image/png' })] } });
    await waitFor(() => expect(stored().updated_at).toBe('photo'));
    await act(() => new Promise((done) => setTimeout(done, 20))); // drawn, too
    expect(nameField().value).toBe('My new desk');
    expect(page.querySelector('img[src="https://cdn.test/a.png"]')).not.toBeNull();
    fireEvent.click(saveButton()!);
    await waitFor(() => expect(h.puts).toEqual([{ display_name: 'My new desk' }]));
  });

  it('the switch and another admin\'s save arrive; the edit stays, and a save undoes neither', async () => {
    await mount();
    type('My new desk');
    await changedElsewhere({ enabled: false, routing_mode: 'round_robin', recording_consent_required: true });
    expect(nameField().value).toBe('My new desk');
    fireEvent.click(saveButton()!);
    await waitFor(() => expect(saveButton()).toBeNull());
    expect(h.puts).toEqual([{ display_name: 'My new desk' }]);
    expect(h.row).toMatchObject({ enabled: false, routing_mode: 'round_robin', recording_consent_required: true });
  });

  it('a page that never saw the other save does not undo it either', async () => {
    await mount();
    h.row = { ...h.row, recording_consent_required: true };
    type('My new desk');
    fireEvent.click(saveButton()!);
    await waitFor(() => expect(saveButton()).toBeNull());
    expect(h.row).toMatchObject({ display_name: 'My new desk', recording_consent_required: true });
  });

  it('the save bar stands above the phone\'s bottom navigation', async () => {
    const page = await mount();
    type('My new desk');
    const bar = page.querySelector('[data-bottom-bar]')!;
    expect(bar.contains(saveButton())).toBe(true);
    // The navigation is fixed at the bottom, 60px high, below md (MobileBottomNav).
    const offset = /(?:^|\s)bottom-\[calc\((\d+)px\+env\(safe-area-inset-bottom\)\)\]/.exec(bar.className);
    expect(Number(offset?.[1])).toBeGreaterThan(60);
    expect(bar.className).toMatch(/(?:^|\s)md:bottom-4(?:\s|$)/);
  });

  it('nothing edited: the page follows the server', async () => {
    await mount();
    await changedElsewhere({ display_name: 'Front desk' });
    await waitFor(() => expect(nameField().value).toBe('Front desk'));
    expect(saveButton()).toBeNull();
  });

  it('what is typed while a save is on its way stays an unsaved change', async () => {
    await mount();
    let letGo!: () => void;
    h.gate = new Promise((done) => { letGo = done; });
    type('First');
    fireEvent.click(saveButton()!);
    await waitFor(() => expect(h.puts).toHaveLength(1));
    type('Second');
    await act(async () => { letGo(); });
    await waitFor(() => expect(stored().display_name).toBe('First'));
    expect(nameField().value).toBe('Second');
    h.gate = null;
    await waitFor(() => expect((saveButton() as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(saveButton()!);
    await waitFor(() => expect(h.puts[1]).toEqual({ display_name: 'Second' }));
    await waitFor(() => expect(saveButton()).toBeNull());
  });

  it('a field or an option added to the call form never gets an id another one had', async () => {
    h.row = { ...h.row, pre_call_form_enabled: true, pre_call_form_schema: [
      { id: 'field_1', type: 'select', label: 'Topic', required: false, options: [{ value: 'option_1', label: 'Blue' }, { value: 'option_2', label: 'Red' }] },
      { id: 'field_2', type: 'text', label: 'Order number', required: false },
    ] };
    const page = await mount();
    const words = en.callCenter.settingsPage;
    fireEvent.mouseDown(screen.getByRole('tab', { name: words.tabs.channels }), { button: 0 });
    // The second option and the second field go; one of each comes.
    const removeOption = Array.from(page.querySelectorAll<HTMLButtonElement>('button')).filter((b) => b.querySelector('.lucide-trash-2, .lucide-trash2') && !b.textContent);
    fireEvent.click(removeOption[1]);
    fireEvent.click(screen.getByRole('button', { name: words.addOption }));
    fireEvent.click(screen.getAllByRole('button', { name: words.removeField })[1]);
    fireEvent.click(screen.getByRole('button', { name: words.addField }));
    fireEvent.click(saveButton()!);
    await waitFor(() => expect(h.puts).toHaveLength(1));
    const [first, second] = h.puts[0].pre_call_form_schema as Array<{ id: string; options?: Array<{ value: string }> }>;
    expect(first.id).toBe('field_1');
    expect(first.options!.map((o) => o.value)).toEqual(['option_1', expect.stringMatching(/^option_[0-9a-f]{8}$/)]);
    expect(second.id).toMatch(/^field_[0-9a-f]{8}$/);
  });

  it('leaving asks only while something is unsaved', async () => {
    await mount();
    expect(hasUnsavedChanges()).toBe(false);
    type('My new desk');
    expect(hasUnsavedChanges()).toBe(true);
    fireEvent.click(saveButton()!);
    await waitFor(() => expect(saveButton()).toBeNull());
    expect(hasUnsavedChanges()).toBe(false);
  });
});
