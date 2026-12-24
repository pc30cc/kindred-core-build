/**
 * Super Admin → Security lists the protections that run. No sign-in or
 * sign-up page shows a captcha and the login route asks for none
 * (server/routes/auth.ts), so the page names none, and Providers → Captcha
 * says that its settings are not used yet.
 */
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import en from '@/i18n/locales/en';
import fa from '@/i18n/locales/fa';
import tr from '@/i18n/locales/tr';

const locales = { en, fa, tr };
type Lang = keyof typeof locales;
const h = vi.hoisted(() => ({ lang: 'en' as string }));
const textOf = (lang: Lang, key: string): string =>
  String(key.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], locales[lang]) ?? key);

vi.mock('@/i18n', () => ({
  useTranslation: () => ({ t: (key: string) => textOf(h.lang as Lang, key), locale: h.lang, dir: h.lang === 'fa' ? 'rtl' : 'ltr' }),
}));
vi.mock('@/hooks/useSecurity', () => {
  const mutation = () => ({ mutate: () => undefined, isPending: false });
  return {
    useSecurityStats: () => ({ data: undefined, isLoading: false }),
    useSecurityEvents: () => ({ data: [], isLoading: false }),
    useBlockedIPs: () => ({ data: [] }),
    useBlockIP: mutation, useUnblockIP: mutation, useResolveSecurityEvent: mutation,
  };
});

const AdminSecurityPage = (await import('@/pages/admin/SecurityPage')).default;

describe.each(['en', 'fa', 'tr'] as const)('Super Admin → Security, %s', (lang) => {
  it('names no captcha, and still lists the lock after failed logins', () => {
    h.lang = lang;
    const { container } = render(<AdminSecurityPage />);
    expect(container.textContent).not.toMatch(/captcha|کپچا/i);
    fireEvent.mouseDown(screen.getByRole('tab', { name: textOf(lang, 'admin.security.tabs.config') }));
    expect(container.textContent).toContain(textOf(lang, 'admin.security.config.fivePerIdentity'));
    expect(container.textContent).not.toMatch(/captcha|کپچا/i);
  });

  it('names both thresholds of the detection that logs a busy address', () => {
    const middleware = readFileSync('server/middleware/security.ts', 'utf8');
    const limit = (name: string) => Number(new RegExp(`const ${name} = (\\d+)`).exec(middleware)?.[1]);
    const text = textOf(lang, 'admin.security.config.detectionLimit') + textOf(lang, 'admin.security.config.globalLimit');
    const digits = text.replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d))).replace(/[.,٬]/g, '');
    for (const name of ['ABUSE_THRESHOLD', 'ABUSE_THRESHOLD_CREDENTIALED']) {
      expect(digits.match(new RegExp(`(?<!\\d)${limit(name)}(?!\\d)`, 'g')), name).toHaveLength(2);
    }
  });

  it('Providers → Captcha says its settings are not used yet', () => {
    expect(textOf(lang, 'adminProviders.types.captcha.desc')).toMatch({ en: /Not used yet/, fa: /هنوز/, tr: /Henüz/ }[lang]);
  });
});

it('the login route has no captcha step a client would have to answer', () => {
  const source = readFileSync('server/routes/auth.ts', 'utf8');
  const login = source.slice(source.indexOf("post('/login'"), source.indexOf("post('/signup'"));
  expect(login).not.toMatch(/captcha/i);
});
