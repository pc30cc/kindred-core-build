/**
 * A suggested question the visitor presses is sent in the words they saw
 * (docs/visitor-widget/P2D.md §6, `ai_question`): the server puts the
 * published translation in the list, and nothing of the original is in it.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { boot, click, flush, resetWindow, type BaseRenderer, type Dict } from './coreFeaturesHarness';

beforeEach(resetWindow);
afterEach(() => { vi.restoreAllMocks(); });

it('a press sends the question as it is shown', async () => {
  const shown = 'Wann kommt mein Paket?';
  const h = boot({
    renderer: (base: BaseRenderer) => ({
      features: { emptyQna: true },
      emptyHtml: (vm?: { qna?: Dict }) => `<div class="messages welcome-only">${base.qnaChipsHtml(vm?.qna)}</div>`,
    }),
    config: { locale: 'de' },
    api: (url) => (url.includes('/qna-suggestions') ? { body: { questions: [{ id: 'q-1', question: shown }] } } : undefined),
  });
  await flush(20);
  h.runtime.__test.setConnectionState('online');
  h.runtime.__test.startNew();
  await flush(20);
  expect(h.fetches.find((url) => url.includes('/qna-suggestions'))).toContain('locale=');
  const chip = h.q('[data-qna-question]')!;
  expect(chip.textContent).toBe(shown);
  click(chip);
  await flush();
  expect(h.posts.find((p) => p.url === 'chat:sendMessage')?.body.text).toBe(shown);
});
