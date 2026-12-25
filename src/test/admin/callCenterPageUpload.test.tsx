/**
 * Super Admin → Call Center: one draft serves every tab. An audio upload
 * saves its own fields and nothing else, and what was changed on the page and
 * not saved yet stays, through the upload and through a later read. Save sends
 * what was changed here only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';

const api = vi.hoisted(() => ({
  settings: {} as Record<string, unknown>, saved: [] as Array<Record<string, unknown>>, reads: 0, listAnswers: Promise.resolve(),
  packs: undefined as unknown[] | undefined,
}));
const toast = vi.hoisted(() => vi.fn());
vi.mock('@/hooks/use-toast', () => ({ toast, useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/lib/call-center-api', async (orig) => {
  const actual = await orig<typeof import('@/lib/call-center-api')>();
  return {
    ...actual,
    callCenterAdminApi: {
      ...actual.callCenterAdminApi,
      // The hold music's link is made anew at every read, as the server does.
      getPlatform: async () => {
        api.reads += 1;
        const link = api.settings.ringback_music_path ? `https://files.example.test/${api.reads}.mp3` : null;
        return { settings: { ...structuredClone(api.settings), ringback_music_url: link }, stats: { enabled_workspaces: 0, active_calls: 0, waiting_calls: 0 }, pack_languages: api.packs };
      },
      listWorkspaces: async () => { await api.listAnswers; return { workspaces: [] }; },
      updatePlatform: async (patch: Record<string, unknown>) => {
        api.saved.push(patch);
        api.settings = { ...api.settings, ...patch };
        return { settings: api.settings };
      },
      uploadRingbackAudio: async ({ kind, queue_position }: { kind: string; queue_position?: number }) => {
        api.settings = kind === 'queue'
          ? { ...api.settings, ringback_queue_audio_paths: { ...(api.settings.ringback_queue_audio_paths as object), [String(queue_position)]: 'q.mp3' } }
          : { ...api.settings, ringback_music_path: 'm.mp3', ringback_music_url: 'https://files.example.test/m.mp3', ringback_mode: 'music', ringback_enabled: true };
        return { settings: structuredClone(api.settings), url: '', file_key: '' };
      },
    },
  };
});

import AdminCallCenterPage from '@/pages/admin/CallCenterPage';

const words = en.callCenter.adminPage;
let client: QueryClient;
beforeEach(() => {
  toast.mockClear();
  api.saved = [];
  api.reads = 0;
  api.packs = undefined;
  api.listAnswers = Promise.resolve();
  api.settings = {
    call_center_enabled: true, disabled_message: { tr: 'Closed' }, max_queue_size_per_workspace: 50, ringback_enabled: false, ringback_mode: 'tone', ringback_music_path: null,
    ringback_music_url: null, ringback_queue_audio_paths: { 1: 'one.mp3' }, max_concurrent_calls_per_workspace: 5,
  };
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});
afterEach(cleanup);

const tab = (name: string) => fireEvent.mouseDown(screen.getByRole('tab', { name }), { button: 0 });
async function openPage() {
  render(
    <QueryClientProvider client={client}>
      <I18nProvider initialLocale="en" initialTranslations={en}><MemoryRouter><AdminCallCenterPage /></MemoryRouter></I18nProvider>
    </QueryClientProvider>,
  );
  await screen.findByRole('tab', { name: words.tabs.limits });
}
const queueSize = () => screen.getByLabelText(words.limits.maxQueue) as HTMLInputElement;
/** One unsaved change: the queue's size, on the limits tab. */
async function openAndType(value = '12') {
  await openPage();
  tab(words.tabs.limits);
  fireEvent.change(queueSize(), { target: { value } });
}
const files = () => Array.from(document.querySelectorAll<HTMLInputElement>('input[type="file"]'));
const upload = (input: HTMLInputElement) => act(async () => {
  fireEvent.change(input, { target: { files: [new File(['x'], 'x.mp3', { type: 'audio/mpeg' })] } });
});
const readAgain = () => act(async () => { await client.refetchQueries({ queryKey: ['call-center', 'admin', 'platform'] }); });
async function saveNow(button = words.ringback.saveBtn) {
  fireEvent.click(screen.getByRole('button', { name: button }));
  await waitFor(() => expect(api.saved).toHaveLength(1));
  return api.saved[0];
}

describe('uploading an audio file', () => {
  it('keeps the unsaved edits, and after the next save both are stored', async () => {
    await openAndType();
    tab(words.tabs.ringback);
    await upload(files()[0]);
    await upload(files()[3]);
    // The uploads are stored already: only the limit is left to save.
    expect(await saveNow()).toEqual({ max_queue_size_per_workspace: 12 });
    expect(api.settings).toMatchObject({
      max_queue_size_per_workspace: 12,
      ringback_mode: 'music', ringback_enabled: true, ringback_music_path: 'm.mp3',
      ringback_queue_audio_paths: { 1: 'one.mp3', 2: 'q.mp3' },
    });
  });

  it('keeps them when the settings are read again, with what changed elsewhere', async () => {
    await openAndType();
    api.settings = { ...api.settings, max_concurrent_calls_per_workspace: 9 };
    await readAgain();
    tab(words.tabs.limits);
    expect(await screen.findByDisplayValue('9')).toBeTruthy();
    expect(queueSize().value).toBe('12');
    tab(words.tabs.ringback);
    expect(await saveNow()).toEqual({ max_queue_size_per_workspace: 12 });
    expect(api.settings).toMatchObject({ max_concurrent_calls_per_workspace: 9 });
  });

  it('after a save nothing is left waiting: the page shows what is read next', async () => {
    api.settings = { ...api.settings, ringback_music_path: 'm.mp3' };
    await openAndType();
    tab(words.tabs.ringback);
    // The page's other list, read again with the settings, answers after them.
    let answer = () => {};
    api.listAnswers = new Promise((done) => { answer = done; });
    await saveNow();
    const link = () => document.querySelector('audio')?.getAttribute('src');
    await waitFor(() => expect(link()).toBe('https://files.example.test/2.mp3'));
    await act(async () => answer());
    await waitFor(() => expect(client.isFetching() + client.isMutating()).toBe(0));
    await readAgain();
    await waitFor(() => expect(link()).toBe('https://files.example.test/3.mp3'));
  });
});

describe('saving', () => {
  it('leaves what another admin changed since this page was read', async () => {
    await openAndType();
    // Saved in another window; this one has read nothing since.
    api.settings = { ...api.settings, call_center_enabled: false, max_concurrent_calls_per_workspace: 9 };
    tab(words.tabs.ringback);
    expect(await saveNow()).toEqual({ max_queue_size_per_workspace: 12 });
    expect(api.settings).toMatchObject({ call_center_enabled: false, max_concurrent_calls_per_workspace: 9 });
    // And the page shows it from the read that follows.
    tab(words.tabs.limits);
    expect(await screen.findByDisplayValue('9')).toBeTruthy();
  });

  it('sends a field once: the next save carries the later change alone, and none sends nothing', async () => {
    await openAndType();
    tab(words.tabs.ringback);
    await saveNow();
    await waitFor(() => expect(client.isFetching() + client.isMutating()).toBe(0));
    fireEvent.click(screen.getByRole('button', { name: words.ringback.saveBtn }));
    tab(words.tabs.limits);
    fireEvent.change(await screen.findByDisplayValue('5'), { target: { value: '7' } });
    tab(words.tabs.ringback);
    fireEvent.click(screen.getByRole('button', { name: words.ringback.saveBtn }));
    await waitFor(() => expect(api.saved).toHaveLength(2));
    expect(api.saved[1]).toEqual({ max_concurrent_calls_per_workspace: 7 });
  });

  it('a limit left empty is asked for by name, never saved as 0', async () => {
    await openAndType('');
    expect(queueSize().value).toBe('');
    tab(words.tabs.ringback);
    fireEvent.click(screen.getByRole('button', { name: words.ringback.saveBtn }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({
      variant: 'destructive', description: expect.stringContaining(words.limits.maxQueue),
    })));
    expect(api.saved).toEqual([]);
  });

  it('offers no text a visitor never sees, and leaves the stored one alone', async () => {
    await openPage();
    expect(screen.queryByDisplayValue('Closed')).toBeNull();
    expect(document.querySelector('textarea')).toBeNull();
  });
});

describe('the call widget\'s languages', () => {
  const GERMAN = { id: 'de', name: 'Deutsch', english: 'German', dir: 'ltr' };
  const openLanguages = async () => {
    await openPage();
    tab(words.tabs.languages);
  };
  const offered = () => screen.queryByRole('switch', { name: /Deutsch/ });

  it('offer a visitor language pack once the platform has one, and save it with the others', async () => {
    Object.assign(api.settings, { widget_default_locale: 'en', widget_available_locales: ['en', 'fa'] });
    api.packs = [GERMAN];
    await openLanguages();
    fireEvent.click(offered()!);
    expect(await saveNow(words.languages.saveBtn)).toEqual({ widget_available_locales: ['en', 'fa', 'de'] });
  });

  it('without one they are English, Persian and Turkish, as they were', async () => {
    Object.assign(api.settings, { widget_default_locale: 'en', widget_available_locales: ['en', 'de'] });
    await openLanguages();
    expect(offered()).toBeNull();
    expect(screen.getByRole('switch', { name: /Persian/ })).toBeTruthy();
  });
});
