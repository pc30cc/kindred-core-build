/**
 * A reply the messenger refused after it was "sent" says under itself that
 * the customer never got it, and why: in the panel's language, without a raw
 * code, and with what to do about it in the Inbox. It used to look like every
 * other reply.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { I18nProvider } from '@/i18n';
import type { Locale } from '@/i18n/config';
import { ReplyNotDelivered } from '@/features/plugins/ReplyNotDelivered';
import { TRANSLATIONS } from './pluginsPages';

const viewer = vi.hoisted(() => ({ role: 'owner', native: false }));
vi.mock('@/lib/native', async (orig) => ({ ...(await orig<Record<string, unknown>>()), isNativePlatform: () => viewer.native }));
vi.mock('@/hooks/useWorkspace', () => ({ useCurrentWorkspace: () => ({ id: 'ws-1', slug: 'shop' }) }));
vi.mock('@/hooks/useWorkspaceRole', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  useWorkspaceRole: () => ({ data: viewer.role }),
}));

beforeEach(() => { Object.assign(viewer, { role: 'owner', native: false }); });
afterEach(cleanup);

function show(metadata: unknown, { channel = 'telegram', locale = 'en' as Locale, showReason = true } = {}) {
  const { container } = render(
    <I18nProvider initialLocale={locale} initialTranslations={TRANSLATIONS[locale]}>
      <MemoryRouter>
        <ReplyNotDelivered metadata={metadata} channel={channel} showReason={showReason} />
      </MemoryRouter>
    </I18nProvider>,
  );
  return container.querySelector<HTMLElement>('[data-reply-undelivered]');
}

const named = (text: string, name: string) => text.split('{{provider}}').join(name);
const failed = (code?: string) => ({ channel_delivery: 'failed', ...(code ? { channel_delivery_error: code } : {}) });

describe('a reply that did not reach the customer', () => {
  it.each([null, undefined, {}, { channel_delivery: 'sent' }, { channel_delivery: 'delivered' }, { channel_delivery: 'read' }])(
    'nothing under a reply that went out or is on its way: %j',
    (metadata) => {
      expect(show(metadata)).toBeNull();
    },
  );

  it.each(['en', 'fa', 'tr'] as const)('says it, and why, in %s', (locale) => {
    const { errors, telegram } = TRANSLATIONS[locale].plugins;
    const line = show(failed('telegram_403'), { locale });
    expect(line?.textContent).toContain(TRANSLATIONS[locale].inbox.notDeliveredLine);
    expect(line?.textContent).toContain(named(errors.provider_refused.title, telegram.name));
    expect(line?.textContent).toContain(named(errors.provider_refused.body, telegram.name));
    expect(line?.textContent).not.toMatch(/telegram_403|\{\{/);
  });

  it.each(['en', 'fa', 'tr'] as const)('a file that was gone: says to attach it again, in %s', (locale) => {
    expect(show(failed('attachment_fetch_failed'), { locale })?.textContent).toContain(TRANSLATIONS[locale].inbox.replyRefused.fileLost);
  });

  it('WhatsApp’s own number for “the 24 hours are over” has its words, without saying twice that it did not arrive', () => {
    const { delivery_failed: words } = TRANSLATIONS.en.plugins.errors;
    for (const code of ['131047', 'whatsapp_131047']) {
      const line = show(failed(code), { channel: 'whatsapp' });
      expect(line?.textContent).toContain(named(words.body, TRANSLATIONS.en.plugins.whatsapp.name));
      expect(line?.textContent).not.toContain(words.title);
      expect(line?.textContent).not.toContain('131047');
      cleanup();
    }
  });

  it.each([
    ['whatsapp', '130497', 'country_not_reached'],
    ['whatsapp', '131030', 'test_number_only'],
    ['x', 'x_recipient_refused', 'x_recipient_refused'],
  ] as const)('says at once what can be done about this one customer (%s, %s)', (channel, code, key) => {
    const { title, body } = TRANSLATIONS.en.plugins.errors[key];
    expect(show(failed(code), { channel })?.textContent).toContain(`${title}. ${body}`);
    expect(screen.queryByRole('link')).toBeNull();
  });

  it.each([['131042', 'payment_required'], ['368', 'account_restricted'], ['131037', 'name_not_approved']] as const)(
    'leads to the plugin when the whole account is held back (%s)', (code, key) => {
      const { errors, whatsapp } = TRANSLATIONS.en.plugins;
      expect(show(failed(code), { channel: 'whatsapp' })?.textContent).toContain(named(errors[key].title, whatsapp.name));
      expect(screen.getByRole('link')).toHaveAttribute('href', '/shop/plugins/whatsapp');
    });

  it('cancelled because the plugin was switched off: names the plugin', () => {
    const line = show(failed('plugin_paused'), { channel: 'instagram' });
    const { errors, instagram } = TRANSLATIONS.en.plugins;
    expect(line?.textContent).toContain(named(errors.plugin_paused.title, instagram.name));
  });

  it('a reason nobody has words for is left out, never shown as a code', () => {
    for (const code of [undefined, 'whatsapp_failed', 'something_new']) {
      expect(show(failed(code))?.textContent).toBe(TRANSLATIONS.en.inbox.notDeliveredLine);
      cleanup();
    }
  });

  it('something to put right on the plugin’s page: leads there, or says whom to ask, and not what to press there', () => {
    const { errors, whatsapp } = TRANSLATIONS.en.plugins;
    const title = named(errors.credential_rejected.title, whatsapp.name);
    const { askOwner, openPlugin } = TRANSLATIONS.en.inbox.replyRefused;
    const reason = () => show(failed('whatsapp_190'), { channel: 'whatsapp' })?.querySelector('p:last-child')?.textContent;

    expect(reason()).toBe(`${title}. ${openPlugin}`);
    expect(screen.getByRole('link', { name: openPlugin })).toHaveAttribute('href', '/shop/plugins/whatsapp');
    cleanup();
    viewer.role = 'agent';
    expect(reason()).toBe(`${title}. ${askOwner}`);
    cleanup();
    Object.assign(viewer, { role: 'owner', native: true });
    expect(reason()).toBe(`${title}. ${askOwner}`);
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('inside a run of replies only the line is shown, and pressing it opens the reason', () => {
    const line = show(failed('telegram_403'), { showReason: false });
    expect(line?.textContent).toBe(TRANSLATIONS.en.inbox.notDeliveredLine);
    const button = screen.getByRole('button', { name: TRANSLATIONS.en.inbox.notDeliveredLine, expanded: false });
    fireEvent.click(button);
    const { errors, telegram } = TRANSLATIONS.en.plugins;
    expect(line?.textContent).toContain(named(errors.provider_refused.body, telegram.name));
    fireEvent.click(button);
    expect(line?.textContent).toBe(TRANSLATIONS.en.inbox.notDeliveredLine);
    expect(button).toHaveAttribute('aria-expanded', 'false');
  });
});
