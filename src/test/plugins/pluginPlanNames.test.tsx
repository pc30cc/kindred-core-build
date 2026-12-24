/**
 * What a plan says about plugins: every plan key a plugin asks for has a
 * name on the plan cards in the three languages, and a card names a mailbox
 * or a store's orders only when the module they need is in the plan too.
 *
 * @vitest-environment jsdom
 */
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@/i18n';
import type { Locale } from '@/i18n/config';
import PlanFeatures from '@/pages/app/billing/account/PlanFeatures';
import { TRANSLATIONS } from './pluginsPages';

vi.mock('@/hooks/useEdition', () => ({ useEdition: () => ({ features: { bale: true } }) }));

const PLAN_KEYS = ['telegram', 'bale', 'whatsapp', 'instagram', 'x', 'gmail', 'commerce', 'commerce_orders', 'commerce_customer_history'];

function cardOf(keys: string[], locale: Locale = 'en'): (string | null)[] {
  render(
    <I18nProvider initialLocale={locale} initialTranslations={TRANSLATIONS[locale]}>
      <PlanFeatures limits={{}} entitlements={Object.fromEntries(keys.map((key) => [key, true]))} />
    </I18nProvider>,
  );
  const more = screen.queryByRole('button');
  more?.click();
  return screen.queryAllByRole('listitem').map((item) => item.textContent);
}

afterEach(cleanup);

describe('the plugins on a plan card', () => {
  it.each(['en', 'fa', 'tr'] as const)('are all named in words (%s)', async (locale) => {
    cardOf([...PLAN_KEYS, 'email_inbox'], locale);
    await vi.waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(PLAN_KEYS.length));
    for (const item of screen.getAllByRole('listitem')) expect(item.textContent).not.toMatch(/billing\.|_/);
  });

  it('leave out what does nothing without its module', () => {
    expect(cardOf(['gmail', 'commerce_orders', 'commerce_customer_history'])).toEqual([]);
  });

  it('leave Yahoo Mail out: nobody can have it for now', () => {
    expect(cardOf(['yahoomail', 'email_inbox'])).toEqual([]);
  });
});
