/**
 * The small pieces the plugins' pages share (features/plugins/ui.tsx), as a
 * screen reader and a password manager meet them.
 *
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConnectField, CopyField } from '@/features/plugins/ui';
import { renderPages, TRANSLATIONS } from './pluginsPages';

const text = TRANSLATIONS.en.plugins.field;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('a field for a secret', () => {
  const show = () => renderPages('/acme/plugins/whatsapp', {
    detail: ['Access token', 'App secret'].map((label) => <ConnectField key={label} label={label} value="abc" onChange={() => {}} secret />),
  });

  it('has a button that says whose text it shows, and only that', () => {
    show();
    fireEvent.click(screen.getByRole('button', { name: `${text.show}: Access token` }));
    const hide = screen.getByRole('button', { name: `${text.hide}: Access token` });
    // "Hide, pressed" would say the opposite.
    expect(hide.hasAttribute('aria-pressed')).toBe(false);
    screen.getByRole('button', { name: `${text.show}: App secret` });
    expect(screen.getByLabelText<HTMLInputElement>('Access token').type).toBe('text');
    expect(screen.getByLabelText<HTMLInputElement>('App secret').type).toBe('password');
  });

  it('is not one a browser fills the panel’s own password into', () => {
    show();
    expect(screen.getByLabelText<HTMLInputElement>('Access token').autocomplete).toBe('one-time-code');
  });
});

it('says aloud what was copied', async () => {
  const writeText = vi.fn(async () => {});
  vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
  renderPages('/acme/plugins/whatsapp', { detail: <CopyField label="Callback URL" value="https://channels.example.com/hook" /> });
  fireEvent.click(screen.getByRole('button', { name: `${text.copy}: Callback URL` }));
  // Not inside the button, whose own name is all that is read of it.
  await waitFor(() => expect(screen.getAllByRole('status').map((said) => said.textContent)).toContain(`${text.copied}: Callback URL`));
  expect(writeText).toHaveBeenCalledWith('https://channels.example.com/hook');
});
