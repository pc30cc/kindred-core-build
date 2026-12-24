/**
 * Providers: a key reads left to right in every language, so the button that
 * shows it stands on the right of the field, where the text does not start.
 */
import { afterEach, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { I18nProvider } from '@/i18n';
import fa from '@/i18n/locales/fa';
import { ProviderConfigForm } from '@/features/providers/ProviderConfigForm';

afterEach(cleanup);

it('the eye is on the right of a left-to-right key, in Persian too', () => {
  const vendor = { name: 'x', label: 'X', description: '', fields: [{ key: 'api_key', label: 'API Key', type: 'password' as const }] };
  render(<I18nProvider initialLocale="fa" initialTranslations={fa}><ProviderConfigForm vendor={vendor} onSubmit={() => {}} /></I18nProvider>);
  const eye = screen.getByRole('button', { name: fa.adminProviders.form.show });
  const input = eye.parentElement!.querySelector('input')!;
  expect(input.dir).toBe('ltr');
  expect(eye.className).toMatch(/\bright-2\b/);
  expect(eye.className).not.toMatch(/\bend-/);
  expect(input.className).toMatch(/\bpr-9\b/);
});
