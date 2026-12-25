/**
 * Settings → Providers → the workspace's own storage for privacy exports
 * (src/features/providers/WorkspacePrivacyStorageCard.tsx):
 *
 *   - the stored keys are not in the browser: a field says its key is saved,
 *     and stays blank in what is sent;
 *   - a key shows as saved for the provider the server holds it for, and no
 *     longer once another provider was saved;
 *   - a storage that could not be loaded is not an empty form: nothing can be
 *     saved over it, and it can be asked for again;
 *   - another workspace starts from its own storage, never from what was typed
 *     for the first.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';

vi.mock('@/lib/toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
// The picker as a native select: jsdom cannot open the real one.
vi.mock('@/components/ui/select', () => ({
  Select: ({ value, onValueChange, children }: { value: string; onValueChange: (v: string) => void; children: React.ReactNode }) => (
    <select aria-label="provider" value={value} onChange={(e) => onValueChange(e.target.value)}>{children}</select>
  ),
  SelectTrigger: () => null,
  SelectValue: () => null,
  SelectContent: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  SelectItem: ({ value, children }: { value: string; children: React.ReactNode }) => <option value={value}>{children}</option>,
}));

import { WorkspacePrivacyStorageCard } from '@/features/providers/WorkspacePrivacyStorageCard';

const SAVED = en.adminProviders.privacyExport.savedKey;
const FAILED = en.adminProviders.privacyExport.loadFailed;
const s3 = { id: 'r1', provider_name: 's3', is_active: true, config: { bucket: 'exports' }, secretSet: { access_key_id: true, secret_access_key: true }, updated_at: '1' };

let stored: Record<string, Record<string, unknown> | null>;
let down: boolean;
const puts: Array<Record<string, unknown>> = [];

beforeEach(() => {
  stored = { a: s3, b: null };
  down = false;
  puts.length = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
    const ws = /workspace-integrations\/(\w+)\/privacy-storage$/.exec(String(url))![1];
    if (down) return json({ error: 'unavailable' }, 503);
    if (init?.method === 'PUT') {
      const body = JSON.parse(String(init.body));
      puts.push(body);
      stored[ws] = { id: 'r2', is_active: true, provider_name: body.provider_name, config: { bucket: body.config.bucket }, secretSet: {}, updated_at: '2' };
    }
    return json({ storage: stored[ws] });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function mount(workspaceId = 'a') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const tree = (id: string) => (
    <QueryClientProvider client={qc}>
      <I18nProvider initialLocale="en" initialTranslations={en}>
        <WorkspacePrivacyStorageCard workspaceId={id} />
      </I18nProvider>
    </QueryClientProvider>
  );
  const view = render(tree(workspaceId));
  return (id: string) => view.rerender(tree(id));
}
const picker = () => screen.findByLabelText('provider') as Promise<HTMLSelectElement>;
const saveButton = () => screen.queryByRole('button', { name: /^Save/ });

describe('the workspace\'s own export storage', () => {
  it('a stored key shows as saved and is not sent', async () => {
    mount();
    await picker();
    expect(screen.getAllByPlaceholderText(SAVED)).toHaveLength(2);
    const bucket = screen.getByDisplayValue('exports');
    fireEvent.change(bucket, { target: { value: 'exports-2' } });
    fireEvent.click(saveButton()!);
    await waitFor(() => expect(puts).toEqual([{ provider_name: 's3', config: { bucket: 'exports-2' } }]));
  });

  it('a key is saved for its own provider only, until another provider is saved', async () => {
    mount();
    const select = await picker();
    fireEvent.change(select, { target: { value: 'minio' } });
    expect(screen.queryAllByPlaceholderText(SAVED)).toHaveLength(0);
    fireEvent.change(select, { target: { value: 's3' } });
    expect(screen.getAllByPlaceholderText(SAVED)).toHaveLength(2);

    fireEvent.change(select, { target: { value: 'minio' } });
    for (const field of ['bucket', 'access_key_id', 'secret_access_key', 'endpoint']) {
      fireEvent.change(document.getElementById(`privacy-storage-${field}`)!, { target: { value: 'x' } });
    }
    fireEvent.click(saveButton()!);
    await waitFor(() => expect(puts).toHaveLength(1));
    await waitFor(() => expect(saveButton()!.hasAttribute('disabled')).toBe(false));
    fireEvent.change(await picker(), { target: { value: 's3' } });
    expect(screen.queryAllByPlaceholderText(SAVED)).toHaveLength(0);
  });

  it('names the empty fields its provider needs and saves nothing', async () => {
    mount('b');
    await picker();
    const told = () => [...document.querySelectorAll('p[role=alert]')].map((e) => e.textContent);
    expect(told()).toEqual([]);
    fireEvent.click(saveButton()!);
    const w = en.settings.providersPage.storage;
    expect(told()).toEqual(
      [w.bucket, w.accessKey, w.secretKey].map((field) => w.fieldRequired.replace('{{field}}', field)),
    );
    expect(document.activeElement?.id).toBe('privacy-storage-bucket');
    expect(puts).toEqual([]);
  });

  it('one stored half-filled reads as not complete', async () => {
    stored.b = { ...s3, config: {}, secretSet: { access_key_id: true }, missing: ['bucket', 'secret_access_key'] };
    mount('b');
    await picker();
    const w = en.settings.providersPage.storage;
    expect(screen.getByRole('status').textContent).toBe(w.notComplete + w.notCompleteHint.replace('{{fields}}', `${w.bucket}, ${w.secretKey}`));
  });

  it('a storage that could not be loaded is no empty form, and is asked for again', async () => {
    down = true;
    mount();
    expect(await screen.findByText(FAILED)).toBeTruthy();
    expect(saveButton()).toBeNull();
    down = false;
    fireEvent.click(screen.getByRole('button', { name: en.common.retry }));
    expect((await picker()).value).toBe('s3');
    expect(screen.getByDisplayValue('exports')).toBeTruthy();
  });

  it('another workspace starts from its own storage', async () => {
    const show = mount('a');
    fireEvent.change(await screen.findByDisplayValue('exports'), { target: { value: 'typed-for-a' } });
    show('b');
    await waitFor(() => expect(saveButton()).toBeTruthy());
    expect(screen.queryByDisplayValue('typed-for-a')).toBeNull();
    expect(screen.queryByDisplayValue('exports')).toBeNull();
  });
});
