/** The banner of a limited platform speaks the panel's language, whichever limit is on. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';
import fa from '@/i18n/locales/fa';
import tr from '@/i18n/locales/tr';

const policy = vi.hoisted(() => ({ value: {} as Record<string, boolean> }));
vi.mock('@/hooks/useWorkspace', () => ({ useActiveWorkspace: () => ({ workspace: { id: 'ws-1' } }) }));
vi.mock('@/hooks/useEffectivePolicy', () => ({ useEffectivePolicy: () => policy.value }));
const { default: DegradedModeBanner } = await import('@/components/realtime/DegradedModeBanner');
afterEach(cleanup);

const WORDS = { en, fa, tr } as const;
const LIMITS = {
  force_polling: 'liveLimited', degraded_mode: 'degraded', operator_load_shedding: 'highLoad',
  priority_only_mode: 'priorityOnly', throttle_new_conversations: 'intakeLimited', slow_mode_messages: 'slowMode',
} as const;

describe.each(['en', 'fa', 'tr'] as const)('in %s', (locale) => {
  it.each(Object.entries(LIMITS))('%s', (limit, key) => {
    policy.value = { [limit]: true };
    render(<I18nProvider initialLocale={locale} initialTranslations={WORDS[locale]}><DegradedModeBanner /></I18nProvider>);
    const words = WORDS[locale].systemBanner[key];
    expect(screen.getByRole('status').textContent).toBe(words);
    if (locale === 'fa') expect(words).not.toMatch(/[A-Za-z]/);
  });

  it('nothing while nothing is limited', () => {
    policy.value = {};
    render(<I18nProvider initialLocale={locale} initialTranslations={WORDS[locale]}><DegradedModeBanner /></I18nProvider>);
    expect(screen.queryByRole('status')).toBeNull();
  });
});
