/**
 * Super Admin → Providers → Storage: what each control sends, and what the
 * panel shows while the pool behind it changes.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor, within, act, configure } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';

vi.mock('@/hooks/useEdition', () => ({ useEdition: () => ({ edition: 'iran' }) }));
const toasts = vi.hoisted(() => vi.fn());
vi.mock('@/hooks/use-toast', () => ({ toast: toasts }));

import { AdminStorageProvidersPanel } from '@/features/providers/AdminStorageProvidersPanel';

const T = en.adminProviders;
type Json = Record<string, unknown>;
type Call = { method: string; path: string; body: Json };

let calls: Call[];
let pool: Json;
let answer: (call: Call) => { status?: number; body?: unknown } | Promise<{ status?: number; body?: unknown }> | null;

const provider = (name: string, extra: Json = {}) => ({
  name, enabled: true, isPrimary: false, config: {}, secretKeys: [], updatedAt: 'x', synchronized: false,
  canServePublicUrls: true, syncedAt: null, dirtyAt: null, dirtyReason: null, retired: false, sync: null, ...extra,
});
const counts = (scanned: number, failed = 0) => ({ scanned, copied: scanned - failed, skipped: 0, failed });
const report = (target: string, n: number, over: Json = {}) => ({
  report: { target, prefix: '', batch: counts(1), total: counts(n), errors: [], nextCursor: 'c', done: false, markedSynchronized: false, ...over },
});
const unfinished = (over: Json = {}) => ({ prefix: '', from: 'bunny_storage', done: false, hasMore: true, total: counts(3), updatedAt: 'x', ...over });

// Long click-throughs: a busy machine needs more than the default five seconds.
vi.setConfig({ testTimeout: 30_000 });
configure({ asyncUtilTimeout: 10_000 });

beforeEach(() => {
  calls = [];
  toasts.mockClear();
  answer = () => null;
  pool = {
    primary: 'bunny_storage', revision: 1, replication: { enabled: true, mirrorDeletes: false }, supported: [],
    providers: [
      provider('bunny_storage', { isPrimary: true }),
      provider('s3', { config: { bucket: 'files', region: 'us-east-1', endpoint: 'https://old.example.com' }, secretKeys: ['access_key_id', 'secret_access_key'] }),
      provider('minio'),
    ],
  };
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const call = { method: init?.method ?? 'GET', path: String(url).split('/api/admin/providers/storage')[1] ?? '', body: init?.body ? JSON.parse(String(init.body)) as Json : {} };
    calls.push(call);
    const custom = await answer(call);
    return new Response(JSON.stringify(custom?.body ?? pool), { status: custom?.status ?? 200 });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

async function open(vendor?: string) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <I18nProvider initialLocale="en" initialTranslations={en}><AdminStorageProvidersPanel /></I18nProvider>
    </QueryClientProvider>,
  );
  if (vendor) { await waitFor(() => expect(selected()).toContain('Bunny')); pick(vendor); }
}
const rail = () => within(document.querySelector('[role="tablist"][aria-orientation="vertical"]') as HTMLElement).getAllByRole('tab');
const selected = () => rail().find((x) => x.getAttribute('aria-selected') === 'true')?.textContent ?? '';
const pick = (label: string) => fireEvent.click(rail().find((x) => x.textContent?.startsWith(label))!);
const button = (name: string) => screen.getAllByRole('button', { name })[0] as HTMLButtonElement;
const input = (value: string) => screen.getByDisplayValue(value) as HTMLInputElement;
const syncs = () => calls.filter((c) => c.path === '/sync');

describe('saving a storage vendor', () => {
  it('sends an emptied plain setting blank, so the server clears it, and never a blank credential', async () => {
    await open('Amazon S3');
    fireEvent.change(input('https://old.example.com'), { target: { value: '' } });
    fireEvent.click(button(T.panel.saveChanges));
    await waitFor(() => expect(calls.some((c) => c.method === 'PUT')).toBe(true));
    expect(calls.find((c) => c.method === 'PUT')!.body.config).toEqual({ bucket: 'files', region: 'us-east-1', endpoint: '' });
  });

  it('offers no form while the pool could not be read', async () => {
    answer = () => ({ status: 503, body: { error: 'x' } });
    await open();
    expect(await screen.findByText(T.panel.settingsLoadFailed)).toBeTruthy();
    expect(screen.queryByRole('button', { name: T.storage.saveAndAdd })).toBeNull();
    answer = () => null;
    fireEvent.click(button(T.panel.retry));
    await waitFor(() => expect(selected()).toContain('Bunny'));
  });

  it('keeps what is typed for a new vendor when the pool changes', async () => {
    await open('Cloudflare R2');
    fireEvent.change(screen.getByPlaceholderText('https://files.example.com'), { target: { value: 'https://cdn.example.com' } });
    pool = { ...pool, revision: 2, replication: { enabled: false, mirrorDeletes: false } };
    fireEvent.click(screen.getAllByRole('switch')[0]);
    await waitFor(() => expect(screen.getAllByRole('switch')[0].getAttribute('aria-checked')).toBe('false'));
    expect(selected()).toContain('Cloudflare R2');
    expect(input('https://cdn.example.com')).toBeTruthy();
  });
});

describe('making a mirror the primary', () => {
  it('one that fell behind since the page was opened: asks, and says what would be missing', async () => {
    pool = { ...pool, providers: [provider('bunny_storage', { isPrimary: true }), provider('s3', { synchronized: true, syncedAt: 'x' })] };
    answer = (c) => (c.path === '/s3/primary' && !c.body.force ? { status: 409, body: { error: 'x', reason: 'not_synchronized' } } : null);
    await open('Amazon S3');
    fireEvent.click(button(T.storage.makePrimary));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).toContain('logos');
    expect(toasts).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: T.storage.forcePromote }));
    await waitFor(() => expect(calls.some((c) => c.path === '/s3/primary' && c.body.force === true)).toBe(true));
  });
});

describe('removing a storage vendor', () => {
  const removeOnce = async () => {
    fireEvent.click(button(T.storage.remove));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: T.storage.remove }));
  };

  it('offers to forget it anyway only when the vendor may still hold data', async () => {
    answer = (c) => (c.method === 'DELETE' ? { status: 409, body: { error: 'still holds objects', reason: 'managed_data_present' } } : null);
    await open('Amazon S3');
    await removeOnce();
    expect(await screen.findByText(T.storage.forceRemoveTitle)).toBeTruthy();
  });

  it.each([[500, undefined], [409, 'revision_conflict']])('shows any other refusal (%s %s) as an error', async (status, reason) => {
    answer = (c) => (c.method === 'DELETE' ? { status, body: { error: 'not now', reason } } : null);
    await open('Amazon S3');
    await removeOnce();
    await waitFor(() => expect(toasts).toHaveBeenCalledWith(expect.objectContaining({ description: 'not now', variant: 'destructive' })));
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('does not offer to remove the primary while other vendors are left', async () => {
    await open('Bunny');
    expect(button(T.storage.remove).disabled).toBe(true);
    expect(screen.getByText(T.storage.removePrimaryBlocked)).toBeTruthy();
    pick('Amazon S3');
    expect(button(T.storage.remove).disabled).toBe(false);
    expect(screen.queryByText(T.storage.removePrimaryBlocked)).toBeNull();
  });

  it('says why a vendor without a public address cannot become the primary', async () => {
    pool = { ...pool, providers: [provider('bunny_storage', { isPrimary: true }), provider('cloudflare_r2', { synchronized: true, canServePublicUrls: false })] };
    await open('Cloudflare R2');
    expect(button(T.storage.makePrimary).disabled).toBe(true);
    expect(screen.getByText(T.storage.promoteNoPublicUrl)).toBeTruthy();
  });

  it('goes back to the primary once the vendor is gone', async () => {
    const left = { ...pool, providers: (pool.providers as { name: string }[]).filter((p) => p.name !== 's3') };
    answer = (c) => (c.method === 'DELETE' ? { body: left } : null);
    await open('Amazon S3');
    await removeOnce();
    await waitFor(() => expect(selected()).toContain('Bunny'));
  });
});

describe('a back-fill', () => {
  it('can be continued after a request was refused, with the count going up by one per batch', async () => {
    let n = 0;
    answer = (c) => {
      if (c.path !== '/sync') return null;
      n += 1;
      if (n === 3) {
        pool = { ...pool, providers: [provider('bunny_storage', { isPrimary: true }), provider('s3', { sync: unfinished({ prefix: 'a/' }) }), provider('minio')] };
        return { status: 429, body: { error: 'Too many sync runs' } };
      }
      return { body: report('s3', n, n === 5 ? { done: true, markedSynchronized: true } : {}) };
    };
    await open('Amazon S3');
    fireEvent.click(button(T.storage.sync.run));
    fireEvent.click(await screen.findByRole('button', { name: T.storage.sync.continue }));
    expect(await screen.findByText(T.storage.sync.completeFull)).toBeTruthy();
    expect(syncs().map((c) => c.body.restart)).toEqual([true, false, false, false, false]);
    expect(syncs()[3].body.prefix).toBeUndefined();
    expect(screen.getByText(T.storage.sync.batches.replace('{{count}}', '4'))).toBeTruthy();
    expect(screen.queryByRole('button', { name: T.storage.sync.continue })).toBeNull();
  });

  it('left unfinished earlier can be continued from the server\'s position, one with a failed object only run again', async () => {
    pool = { ...pool, providers: [
      provider('bunny_storage', { isPrimary: true }), provider('s3', { sync: unfinished() }),
      provider('minio', { sync: unfinished({ total: counts(3, 1) }) }),
    ] };
    await open('Amazon S3');
    expect(button(T.storage.sync.continue)).toBeTruthy();
    pick('MinIO');
    expect(screen.queryByRole('button', { name: T.storage.sync.continue })).toBeNull();
  });

  it('is shown on its own vendor only, and no second one starts meanwhile', async () => {
    let finish: (v: { body: unknown }) => void = () => {};
    answer = (c) => (c.path === '/sync' ? new Promise((resolve) => { finish = resolve; }) : null);
    await open('Amazon S3');
    fireEvent.click(button(T.storage.sync.run));
    await waitFor(() => expect(syncs()).toHaveLength(1));
    pick('MinIO');
    expect(button(T.storage.sync.run).disabled).toBe(true);
    await act(async () => { finish({ body: report('s3', 1, { done: true, markedSynchronized: true }) }); });
    await waitFor(() => expect(button(T.storage.sync.run).disabled).toBe(false));
    expect(screen.queryByText(T.storage.sync.completeFull)).toBeNull();
    pick('Amazon S3');
    expect(screen.getByText(T.storage.sync.completeFull)).toBeTruthy();
  });

  it('stops asking once the panel is left', async () => {
    let finish: (v: { body: unknown }) => void = () => {};
    answer = (c) => (c.path === '/sync' ? new Promise((resolve) => { finish = resolve; }) : null);
    await open('Amazon S3');
    fireEvent.click(button(T.storage.sync.run));
    await waitFor(() => expect(syncs()).toHaveLength(1));
    cleanup();
    finish({ body: report('s3', 1) });
    await new Promise((r) => setTimeout(r, 20));
    expect(syncs()).toHaveLength(1);
  });
});

it('a refused test upload is said in words, with the status and the code of the service', async () => {
  answer = (call) => (call.path.endsWith('/test')
    ? { body: { success: false, latencyMs: 5, error: 'S3 upload failed: 403 SignatureDoesNotMatch' } } : null);
  const mounted = render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <I18nProvider initialLocale="en" initialTranslations={en}><AdminStorageProvidersPanel /></I18nProvider>
    </QueryClientProvider>,
  );
  fireEvent.click((await mounted.findAllByRole('button', { name: T.panel.test }))[0]);
  await waitFor(() => expect(toasts).toHaveBeenCalledWith(expect.objectContaining({
    title: T.panel.testFailed, description: T.storage.testRefused.replace('{{code}}', '403 SignatureDoesNotMatch'),
  })));
});
