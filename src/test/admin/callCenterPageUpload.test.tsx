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
}));
vi.mock('@/hooks/use-toast', () => ({ toast: vi.fn(), useToast: () => ({ toast: vi.fn() }) }));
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
        return { settings: { ...structuredClone(api.settings), ringback_music_url: link }, stats: { enabled_workspaces: 0, active_calls: 0, waiting_calls: 0 } };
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
  api.saved = [];
  api.reads = 0;
  api.listAnswers = Promise.resolve();
  api.settings = {
    call_center_enabled: true, disabled_message: {}, ringback_enabled: false, ringback_mode: 'tone', ringback_music_path: null,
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
  return screen.findByPlaceholderText(words.disabledMessage.placeholders.tr);
}
const openAndType = async () => fireEvent.change(await openPage(), { target: { value: 'Closed today' } });
const files = () => Array.from(document.querySelectorAll<HTMLInputElement>('input[type="file"]'));
const upload = (input: HTMLInputElement) => act(async () => {
  fireEvent.change(input, { target: { files: [new File(['x'], 'x.mp3', { type: 'audio/mpeg' })] } });
});
const readAgain = () => act(async () => { await client.refetchQueries({ queryKey: ['call-center', 'admin', 'platform'] }); });
async function saveNow() {
  fireEvent.click(screen.getByRole('button', { name: words.ringback.saveBtn }));
  await waitFor(() => expect(api.saved).toHaveLength(1));
  return api.saved[0];
}

describe('uploading an audio file', () => {
  it('keeps the unsaved edits, and after the next save both are stored', async () => {
    await openAndType();
    tab(words.tabs.ringback);
    await upload(files()[0]);
    await upload(files()[3]);
    // The uploads are stored already: only the message is left to save.
    expect(await saveNow()).toEqual({ disabled_message: { tr: 'Closed today' } });
    expect(api.settings).toMatchObject({
      disabled_message: { tr: 'Closed today' },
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
    tab(words.tabs.kill);
    expect((screen.getByPlaceholderText(words.disabledMessage.placeholders.tr) as HTMLTextAreaElement).value).toBe('Closed today');
    tab(words.tabs.ringback);
    expect(await saveNow()).toEqual({ disabled_message: { tr: 'Closed today' } });
    expect(api.settings).toMatchObject({ max_concurrent_calls_per_workspace: 9 });
  });

  it('keeps a JSON text that is not finished yet', async () => {
    await openPage();
    fireEvent.click(screen.getByRole('button', { name: words.disabledMessage.advancedJson }));
    const json = () => document.querySelector('textarea')!;
    fireEvent.change(json(), { target: { value: '{"tr": "Closed' } });
    api.settings = { ...api.settings, disabled_message: { tr: 'Another text' }, max_concurrent_calls_per_workspace: 9 };
    await readAgain();
    tab(words.tabs.limits);
    expect(await screen.findByDisplayValue('9')).toBeTruthy();
    tab(words.tabs.kill);
    fireEvent.click(screen.getByRole('button', { name: words.disabledMessage.advancedJson }));
    expect(json().value).toBe('{"tr": "Closed');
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
    expect(await saveNow()).toEqual({ disabled_message: { tr: 'Closed today' } });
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
});
