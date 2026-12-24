/**
 * The smart action editor's studio says why the message is not shown yet in
 * the panel's language, with the numbers the evaluator reported: seconds on
 * the page, seconds without a move, hours since it was last shown. Never the
 * evaluator's own field names.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';

const lang = vi.hoisted(() => ({ ui: 'en' as 'en' | 'fa' | 'tr' }));
vi.mock('@/i18n', async () => {
  const dicts: Record<string, unknown> = {
    en: (await import('@/i18n/locales/en')).default,
    fa: (await import('@/i18n/locales/fa')).default,
    tr: (await import('@/i18n/locales/tr')).default,
  };
  const t = (k: string, vars: Record<string, unknown> = {}) => {
    const v = k.split('.').reduce<unknown>((o, part) => (o as Record<string, unknown> | undefined)?.[part], dicts[lang.ui]);
    return typeof v === 'string' ? v.replace(/\{\{(\w+)\}\}/g, (_, name) => String(vars[name])) : k;
  };
  return { useTranslation: () => ({ t, locale: lang.ui, dir: lang.ui === 'fa' ? 'rtl' : 'ltr' }) };
});
vi.mock('@/components/app/widget/WidgetLivePreview', () => ({ WidgetLivePreview: () => null }));

import { SmartRulePreviewStudio } from '@/components/app/widget/smart/SmartRulePreviewStudio';
import { createEmptySmartRule, type SmartRuleDraft } from '@/lib/widget/smartRules';

beforeAll(() => {
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };
});
afterEach(() => { cleanup(); lang.ui = 'en'; });

function studio(over: Partial<SmartRuleDraft>) {
  const draft = {
    ...createEmptySmartRule('en', 'UTC'),
    content_config: { default_locale: 'en', locales: { en: { title: '', body: 'Need help?', cta_label: '' } } },
    ...over,
  } as SmartRuleDraft;
  const { container } = render(
    <SmartRulePreviewStudio draft={draft} settings={{}} brandName="Acme" locale="en" locales={['en']} localeLabels={{ en: 'English' }} />,
  );
  return container;
}

describe('why the message waits', () => {
  it.each([
    ['en', '0s of 20s'], ['fa', '0 از 20 ثانیه'], ['tr', '20 sn içinde 0 sn'],
  ] as const)('%s: the time on the page', (ui, text) => {
    lang.ui = ui;
    const said = studio({ trigger_config: { type: 'time_on_page', seconds: 20 } }).textContent!;
    expect(said).toContain(text);
    expect(said).not.toMatch(/required:|elapsed:/);
  });

  it('the time without a move', () => {
    const said = studio({ trigger_config: { type: 'inactivity', seconds: 30 } }).textContent!;
    expect(said).toContain('0s of 30s');
    expect(said).not.toMatch(/required:|elapsed:/);
  });

  it.each([['en', '0h of 24h'], ['fa', '0 از 24 ساعت'], ['tr', '24 saat içinde 0 saat']] as const)('%s: the hours between two times', (ui, text) => {
    lang.ui = ui;
    const el = studio({ trigger_config: { type: 'page_load' }, frequency_config: { mode: 'cooldown_hours', hours: 24 } });
    // Shown a minute ago: the studio's slider of earlier times.
    const slider = [...el.querySelectorAll('[role="slider"]')].pop() as HTMLElement;
    fireEvent.keyDown(slider, { key: 'ArrowRight' });
    expect(el.textContent).toContain(text);
  });
});
