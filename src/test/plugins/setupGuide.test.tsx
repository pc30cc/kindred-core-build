/**
 * The set-up guide and the live pieces its steps hold (a form, a download…):
 * the pieces are there with the words, without them when they cannot be
 * loaded, and are never moved once they have been shown. What a messenger's
 * own form does with that is in messengerPanel.test.tsx.
 *
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { GUIDE_LOADERS } from '@/features/plugins/guides';
import { SetupGuide } from '@/features/plugins/SetupGuide';
import { renderPages, TRANSLATIONS } from './pluginsPages';

const text = TRANSLATIONS.en.plugins.guide;

const show = () => {
  renderPages('/acme/plugins/gmail', { detail: <SetupGuide pluginId="gmail" slots={{ connect: <input aria-label="the piece" /> }} /> });
};
const piece = () => screen.findByLabelText<HTMLInputElement>('the piece');

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it('waits for the words, and then stands in the step that needs it', async () => {
  show();
  expect(screen.queryByLabelText('the piece')).toBeNull();
  expect((await piece()).closest('[data-setup-step]')).not.toBeNull();
});

it('is there also when the words cannot be loaded, and stays where it is when they come after all', async () => {
  const guide = await GUIDE_LOADERS.en.gmail();
  const load = vi.spyOn(GUIDE_LOADERS.en, 'gmail').mockRejectedValue(new Error('gone'));
  show();
  await screen.findByText(text.loadFailed, undefined, { timeout: 3_000 });
  const field = await piece();
  field.focus();
  load.mockResolvedValue(guide);
  fireEvent.click(screen.getByRole('button', { name: text.retry }));
  await screen.findByText(text.steps);
  expect(screen.queryByText(text.loadFailed)).toBeNull();
  expect(document.activeElement).toBe(field);
});
