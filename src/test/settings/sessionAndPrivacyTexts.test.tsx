/**
 * The question that ends a session has two different buttons in every
 * language; a wrong password is said in the panel's language; a role has one
 * name wherever it is chosen.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';
import fa from '@/i18n/locales/fa';
import tr from '@/i18n/locales/tr';

const toast = vi.hoisted(() => vi.fn());
vi.mock('@/hooks/use-toast', () => ({ toast }));
const { ReauthDialog } = await import('@/components/privacy/ReauthDialog');
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

describe('texts', () => {
  it.each([['fa', fa], ['en', en], ['tr', tr]] as const)('%s: ending a session is not "cancel"', (_l, words) => {
    const bare = (text: string) => text.toLocaleLowerCase('tr').replace(/ et$/, '');
    expect(bare(words.security.revoke)).not.toBe(bare(words.common.cancel));
  });

  it.each([['fa', fa], ['en', en], ['tr', tr]] as const)('%s: a viewer has one name', (_l, words) => {
    expect(words.staffAccess.roles.viewer).toBe(words.invitations.roles.viewer);
  });

  it('a wrong password is said in Persian', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'Invalid password' }), { status: 401 })));
    render(
      <I18nProvider initialLocale="fa" initialTranslations={fa as unknown as typeof en}>
        <ReauthDialog open onOpenChange={() => undefined} onConfirmed={() => undefined} />
      </I18nProvider>,
    );
    fireEvent.change(document.getElementById('reauth-password')!, { target: { value: 'x' } });
    fireEvent.click(screen.getByRole('button', { name: fa.privacy.reauth.confirm }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ description: fa.privacy.reauth.failedDescription })));
  });
});
