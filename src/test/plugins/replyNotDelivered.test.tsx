/**
 * A reply the messenger refused after it was "sent" says under itself that
 * the customer never got it, and why: in the panel's language, without a raw
 * code. It used to look like every other reply.
 *
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { I18nProvider } from '@/i18n';
import type { Locale } from '@/i18n/config';
import { ReplyNotDelivered } from '@/features/plugins/ReplyNotDelivered';
import { TRANSLATIONS } from './pluginsPages';

afterEach(cleanup);

function show(metadata: unknown, { channel = 'telegram', locale = 'en' as Locale, showReason = true } = {}) {
  const { container } = render(
    <I18nProvider initialLocale={locale} initialTranslations={TRANSLATIONS[locale]}>
      <ReplyNotDelivered metadata={metadata} channel={channel} showReason={showReason} />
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
    expect(line?.textContent).toContain(TRANSLATIONS[locale].inbox.notDelivered);
    expect(line?.textContent).toContain(named(errors.provider_refused.title, telegram.name));
    expect(line?.textContent).toContain(named(errors.provider_refused.body, telegram.name));
    expect(line?.textContent).not.toMatch(/telegram_403|\{\{/);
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

  it('cancelled because the plugin was switched off: names the plugin', () => {
    const line = show(failed('plugin_paused'), { channel: 'instagram' });
    const { errors, instagram } = TRANSLATIONS.en.plugins;
    expect(line?.textContent).toContain(named(errors.plugin_paused.title, instagram.name));
  });

  it('a reason nobody has words for is left out, never shown as a code', () => {
    for (const code of [undefined, 'whatsapp_failed', 'something_new']) {
      expect(show(failed(code))?.textContent).toBe(TRANSLATIONS.en.inbox.notDelivered);
      cleanup();
    }
  });

  it('inside a run of replies only the line is shown, with the reason as its tooltip', () => {
    const line = show(failed('telegram_403'), { showReason: false });
    expect(line?.textContent).toBe(TRANSLATIONS.en.inbox.notDelivered);
    const { errors, telegram } = TRANSLATIONS.en.plugins;
    expect(line?.title).toContain(named(errors.provider_refused.body, telegram.name));
  });
});
