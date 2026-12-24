/** A count of one takes the text's `_one` words; every other count the text itself. */
import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { I18nProvider, useI18n } from '@/i18n';

function Counts() {
  const { t } = useI18n();
  return (
    <ul>
      {[0, 1, 2].map((count) => <li key={count}>{t('adminProviders.panel.fields', { count })}</li>)}
      <li>{t('admin.audit.resultCount', { count: '1' })}</li>
    </ul>
  );
}

it('one field, two fields', async () => {
  localStorage.setItem('app-locale', 'en');
  localStorage.setItem('app-locale-choice', 'en');
  render(<I18nProvider><Counts /></I18nProvider>);
  expect(await screen.findByText('1 field')).toBeInTheDocument();
  expect(screen.getByText('0 fields')).toBeInTheDocument();
  expect(screen.getByText('2 fields')).toBeInTheDocument();
  expect(screen.getByText(/^1 record\b(?!s)/)).toBeInTheDocument();
});
