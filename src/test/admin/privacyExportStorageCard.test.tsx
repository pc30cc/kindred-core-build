/**
 * Super Admin → Providers → Privacy Export Storage
 * (src/features/providers/PrivacyExportStorageCard.tsx). The form is what is
 * stored, or it says otherwise:
 *
 *   - a policy that could not be loaded is not another one: nothing can be
 *     saved over it, and it can be asked for again;
 *   - while nothing is stored, the card says so;
 *   - a credential shows as saved while the server holds it: once another
 *     provider is saved, the former one's are asked for again;
 *   - it offers only what the platform does: whatever this card saves names a
 *     provider, so there is no fallback to switch on.
 *
 * The stand-in server keeps and redacts as the real route does.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';
import fa from '@/i18n/locales/fa';
import { keepStoredRuntimeSecrets, redactRuntimeConfigValue } from '../../../server/lib/secretRedaction';

vi.mock('@/hooks/use-toast', () => ({ toast: vi.fn() }));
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

import { PrivacyExportStorageCard } from '@/features/providers/PrivacyExportStorageCard';
import { AdminAuthStatusCard } from '@/features/providers/AdminAuthStatusCard';

const T = en.adminProviders.privacyExport;
const S3 = { provider: 's3', config: { bucket: 'exports', access_key_id: 'dummy-id', secret_access_key: 'dummy-secret' } };

let stored: unknown;
let down: boolean;
let puts: number;

beforeEach(() => {
  stored = S3;
  down = false;
  puts = 0;
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
    if (down) return json({ error: 'unavailable' }, 503);
    if (init?.method === 'PUT') {
      puts += 1;
      stored = keepStoredRuntimeSecrets(stored, JSON.parse(String(init.body)).value);
      return json({ success: true });
    }
    return json(redactRuntimeConfigValue(stored));
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const mount = () => render(<I18nProvider initialLocale="en" initialTranslations={en}><PrivacyExportStorageCard /></I18nProvider>);
const picker = () => screen.findByLabelText('provider') as Promise<HTMLSelectElement>;
const saveButton = () => screen.queryByRole('button', { name: T.save });
async function save() {
  const before = puts;
  fireEvent.click(saveButton()!);
  await waitFor(() => expect(puts).toBe(before + 1));
  await waitFor(() => expect(saveButton()!.hasAttribute('disabled')).toBe(false));
}

describe('the platform\'s privacy export storage', () => {
  it('a policy that could not be loaded is not shown as another one, and is asked for again', async () => {
    down = true;
    mount();
    expect(await screen.findByText(T.loadFailed)).toBeTruthy();
    expect(saveButton()).toBeNull();
    down = false;
    fireEvent.click(screen.getByRole('button', { name: en.common.retry }));
    expect((await picker()).value).toBe('s3');
    expect(screen.queryByText(T.nothingSaved)).toBeNull();
    await save();
    expect(stored).toEqual(S3);
  });

  it('while nothing is stored, the card says so', async () => {
    stored = null;
    mount();
    await picker();
    expect(screen.getByText(T.nothingSaved)).toBeTruthy();
    await save();
    expect(screen.queryByText(T.nothingSaved)).toBeNull();
  });

  it('a credential shows as saved only while the server holds it', async () => {
    mount();
    const select = await picker();
    expect(screen.getAllByPlaceholderText(T.savedKey)).toHaveLength(2);
    fireEvent.change(select, { target: { value: 'cloudflare_r2' } });
    await save();
    expect((stored as { provider: string }).provider).toBe('cloudflare_r2');
    fireEvent.change(await picker(), { target: { value: 's3' } });
    expect(screen.queryAllByPlaceholderText(T.savedKey)).toHaveLength(0);
  });

  it('offers no fallback: a policy saved here always names a provider', async () => {
    const { container } = mount();
    await picker();
    expect(screen.queryByRole('switch')).toBeNull();
    expect(container.textContent).not.toMatch(/fallback/i);
  });
});

it('this card and the sign-in one speak Persian; only names stay Latin', async () => {
  render(<I18nProvider initialLocale="fa" initialTranslations={fa}><AdminAuthStatusCard /><PrivacyExportStorageCard /></I18nProvider>);
  await screen.findByRole('button', { name: fa.adminProviders.privacyExport.save });
  const names = /Supabase Auth|Auth0|Clerk|Firebase Auth|Supabase|HttpOnly|Argon2id|Amazon S3|Cloudflare R2|MinIO|DigitalOcean Spaces|BunnyCDN Storage|Region|Endpoint/g;
  expect((document.body.textContent ?? '').replace(names, ' ').match(/[A-Za-z]+/g) ?? []).toEqual([]);
});
