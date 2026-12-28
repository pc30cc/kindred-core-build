/**
 * AI Translate's dialog (docs/visitor-widget/P2D.md §7.3): nothing is spent by
 * opening it, one press is one request id however many turns it takes, and
 * what is done stays done.
 */
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AiTranslateDialog, type AiTranslateDialogProps } from '@/features/contentTranslation/AiTranslateDialog';
import { inHalves } from '@/hooks/useContentTranslations';
import { AiAgentApiError } from '@/lib/ai-agent/client';
import { contentServer, type ContentServer, type Original } from './fakeServer';
import { show } from './harness';

const TEXTS: Original[] = [
  { kind: 'widget_text', field: 'welcome', source: 'Welcome!' },
  { kind: 'widget_text', field: 'placeholder', source: 'Write here' },
];
const WELCOME = { kind: 'widget_text', item_id: '', field: 'welcome' };
let server: ContentServer;
const open = (props: Partial<AiTranslateDialogProps> = {}) =>
  show(server, <AiTranslateDialog workspaceId="ws-1" languages={['de']} open onOpenChange={() => {}} {...props} />);
const start = () => document.querySelector<HTMLButtonElement>('[data-ai-start]');
const counted = () => waitFor(() => { expect(start()).not.toBeNull(); return start()!; });
const presses = () => server.sent('POST /ai/translate') as Array<{ request_id: string; language: string; texts: unknown[]; again?: boolean; accept_consumption: boolean }>;
const result = (name: string) => document.querySelector(`[data-result="${name}"]`)?.textContent;

beforeAll(() => { (globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} }; });
beforeEach(() => { server = contentServer(structuredClone(TEXTS)); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('AI Translate', () => {
  it('counts for free, says what it uses, and spends nothing until its button is pressed', async () => {
    open();
    const button = await counted();
    expect(document.querySelector('[data-consumption-notice]')!.textContent).toContain('uses the workspace’s AI credit');
    expect(document.querySelector('[data-estimate="texts"]')!.textContent).toContain('2');
    expect(document.querySelector('[data-estimate="characters"]')!.textContent).toContain('18');
    expect(document.querySelector('[data-estimate="cost"]')!.textContent).toContain('0.02');
    expect(presses()).toHaveLength(0);

    fireEvent.click(button);
    await waitFor(() => expect(result('drafts')).toContain('2'));
    expect(presses()).toEqual([expect.objectContaining({ language: 'de', accept_consumption: true })]);
    expect(presses()[0]).not.toHaveProperty('again');
    expect(server.view(WELCOME, 'de').status).toBe('draft_generated');
    expect(server.view(WELCOME, 'de').published).toBeNull();
  });

  it('has nothing to start when nothing is missing or outdated', async () => {
    for (const { field, source } of TEXTS) server.write({ ...WELCOME, field }, 'de', { live: 'x', liveOf: `h:${source}` });
    open();
    expect(await screen.findByText(/nothing is charged/)).toBeTruthy();
    expect(start()).toBeNull();
  });

  it('translates what has a translation only after a tick of its own', async () => {
    server.write(WELCOME, 'de', { live: 'Willkommen!', liveOf: 'h:Welcome!' });
    open({ texts: [WELCOME], again: true });
    const button = await counted();
    expect(button.disabled).toBe(true);
    fireEvent.click(document.querySelector('[data-again]')!);
    expect(button.disabled).toBe(false);
    fireEvent.click(button);
    await waitFor(() => expect(result('drafts')).toContain('1'));
    expect(presses()[0].again).toBe(true);
    expect(server.view(WELCOME, 'de').published!.text).toBe('Willkommen!');
  });

  it('cannot be started without a price', async () => {
    server.cost = null;
    open();
    expect((await counted()).disabled).toBe(true);
    expect(screen.getByRole('alert').textContent).toContain('no price yet');
  });

  it('takes several languages, and only the ticked ones', async () => {
    open({ languages: ['de', 'fr'] });
    await counted();
    expect(document.querySelector('[data-estimate="texts"]')!.textContent).toContain('4');
    fireEvent.click(screen.getByRole('checkbox', { name: /German/ }));
    expect(document.querySelector('[data-estimate="texts"]')!.textContent).toContain('2');
    fireEvent.click(start()!);
    await waitFor(() => expect(result('drafts')).toContain('2'));
    expect(presses().map((one) => one.language)).toEqual(['fr']);
  });

  it('asks again for what one turn did not finish, under the same request id', async () => {
    server.ai_results.set('placeholder', [{ status: 'more' }]);
    open();
    fireEvent.click(await counted());
    await waitFor(() => expect(result('drafts')).toContain('2'));
    expect(presses().map((one) => one.texts.length)).toEqual([2, 1]);
    expect(new Set(presses().map((one) => one.request_id)).size).toBe(1);
  });

  it('a lost connection: says so, and "Go on" sends the rest under the same id', async () => {
    server.answers.set('POST /ai/translate', ['offline']);
    open();
    fireEvent.click(await counted());
    await waitFor(() => expect(document.querySelector('[data-stopped]')).not.toBeNull());
    expect(result('left')).toContain('2');
    fireEvent.click(screen.getByRole('button', { name: 'Go on' }));
    await waitFor(() => expect(result('drafts')).toContain('2'));
    expect(new Set(presses().map((one) => one.request_id)).size).toBe(1);
    expect(server.paid).toEqual(['welcome|de', 'placeholder|de']);
  });

  it('stops at once when the credit is used up, says why each text failed, and offers no "Go on"', async () => {
    server.answers.set('POST /ai/translate', [{ status: 200, body: {
      results: TEXTS.map(({ field }) => ({ ...WELCOME, field, status: 'failed', error: 'ai_allowance_exhausted' })), stopped: 'ai_allowance_exhausted',
    } }]);
    open({ languages: ['de', 'fr'] });
    fireEvent.click(await counted());
    await waitFor(() => expect(document.querySelector('[data-stopped="ai_allowance_exhausted"]')).not.toBeNull());
    expect(presses()).toHaveLength(1);
    expect(result('failed')).toContain('2');
    expect(result('left')).toContain('2');
    expect(screen.queryByRole('button', { name: 'Go on' })).toBeNull();
  });
});

describe('a change of many texts', () => {
  const rows = (n: number) => Array.from({ length: n }, (_, i) => [{ id: `r${i}`, revision: 1 }]);
  const refusal = (status: number) => new AiAgentApiError({ message: 'x', status, code: 'translation_changed', body: null, url: '', method: 'POST' });

  it('leaves out only the text that is refused, and never divides an article', async () => {
    const article = [{ id: 'a', revision: 1 }, { id: 'b', revision: 1 }];
    const sent: string[][] = [];
    const answer = await inHalves([...rows(7), article], async (some) => {
      sent.push(some.map((one) => one.id));
      if (some.some((one) => one.id === 'r3')) throw refusal(409);
    });
    expect(answer).toEqual({ done: 8, left: 1, reason: 'translation_changed' });
    expect(sent.every((some) => some.includes('a') === some.includes('b'))).toBe(true);
  });

  it('sends at most 200 at a time and stops at an outage', async () => {
    const sizes: number[] = [];
    expect(await inHalves(rows(450), async (some) => { sizes.push(some.length); })).toEqual({ done: 450, left: 0, reason: null });
    expect(sizes).toEqual([200, 200, 50]);
    const tries = vi.fn(async () => { throw refusal(503); });
    expect((await inHalves(rows(450), tries)).left).toBe(450);
    expect(tries).toHaveBeenCalledTimes(1);
  });
});
