/**
 * The bar of a translated conversation: off, a quiet button that says what
 * translation uses before it is turned on; on, both languages, each with its
 * menu, and the person's own choice of one text or both; and what to do when
 * the visitor's language is not known, translation stopped, or it could not be
 * read.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fakeTranslationServer, refusal, say, settingsOf, viewOf } from './fakeTranslationServer';
import type { PlanAccess } from '@/lib/planAccess';

const toastSpy = vi.hoisted(() => vi.fn());
const me = vi.hoisted(() => ({ id: 'me' }));
vi.mock('@/i18n', async () => {
  const { say: t } = await import('./fakeTranslationServer');
  return { useTranslation: () => ({ t, dir: 'ltr', locale: 'en' }) };
});
vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => ({ user: me }) }));
vi.mock('@/hooks/use-toast', () => ({ toast: toastSpy }));

const { useThreadTranslation } = await import('@/hooks/useThreadTranslation');
const { ThreadTranslationBar, TranslateThreadButton } = await import('@/components/inbox/translation/ThreadTranslationBar');
const { TranslatedBubble } = await import('@/components/inbox/translation/TranslatedBubble');
const { useOtherTexts } = await import('@/components/inbox/translation/bubbleText');

const server = fakeTranslationServer();
const plan = (on: boolean): Pick<PlanAccess, 'status' | 'feature' | 'module'> => ({ status: 'ready', feature: (key) => on && key === 'ai_message_translation', module: () => true });

function Thread({ allowed = true, metadata = {} }: { allowed?: boolean; metadata?: object }) {
  const translation = useThreadTranslation({
    workspaceId: 'ws-1', conversationId: 'c-1', conversation: { metadata }, messages: [], translated: undefined, draftKey: 'inbox:me:ws-1:c-1', draftText: '', plan: plan(allowed),
  });
  return <><TranslateThreadButton translation={translation} /><ThreadTranslationBar translation={translation} /><i data-gate={translation.gate} /></>;
}
function mount(props: Parameters<typeof Thread>[0] = {}, message?: React.ReactNode) {
  return render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><Thread {...props} />{message}</QueryClientProvider>);
}
const bar = () => document.querySelector('[data-translation="bar"]') as HTMLElement | null;
const menu = async (name: RegExp) => {
  fireEvent.keyDown(await screen.findByRole('button', { name }), { key: 'Enter' });
  return screen.findByRole('menu');
};

beforeEach(() => {
  server.reset();
  localStorage.clear();
  me.id = 'me';
  toastSpy.mockReset();
  vi.stubGlobal('fetch', server.fetch);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('who is asked nothing', () => {
  it.each([
    ['the plan does not have it', { allowed: false }],
    ['the conversation came from another channel', { metadata: { channel: 'telegram' } }],
  ])('%s: no button and no request', async (_why, props) => {
    mount(props);
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    expect(bar()).toBeNull();
    expect(server.calls).toEqual([]);
  });

  it.each([
    ['an older server without the address', { status: 404, body: { error: 'not_found' } }],
    ['the plan lost it meanwhile', refusal(403, 'feature_not_available')],
    ['the database update is missing', { body: settingsOf({ ready: false, enabled: false }) }],
  ])('%s: no button, and replies go as always', async (_why, answer) => {
    server.routes['GET /settings'] = () => answer;
    mount();
    await waitFor(() => expect(document.querySelector('[data-gate="off"]')).toBeTruthy());
    await waitFor(() => expect(server.of('GET /settings')).toHaveLength(1));
    await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    expect(bar()).toBeNull();
  });
});

describe('turning it on', () => {
  it('says what it uses first; nothing is turned on before that is confirmed', async () => {
    mount();
    fireEvent.click(await screen.findByRole('button', { name: say('messageTranslation.bar.translateTip') }));
    const dialog = await screen.findByRole('alertdialog');
    for (const part of ['credit', 'newest', 'corrections', 'everyone']) {
      expect(within(dialog).getByText(say(`messageTranslation.optIn.${part}`))).toBeTruthy();
    }
    fireEvent.click(within(dialog).getByRole('button', { name: say('messageTranslation.optIn.cancel') }));
    expect(server.of('PUT /settings')).toEqual([]);

    fireEvent.click(screen.getByRole('button', { name: say('messageTranslation.bar.translateTip') }));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: say('messageTranslation.optIn.turnOn') }));
    await waitFor(() => expect(bar()?.dataset.translationState).toBe('on'));
    expect(server.of('PUT /settings').map((c) => c.body)).toEqual([
      { workspace_id: 'ws-1', conversation_id: 'c-1', enabled: true, accept_consumption: true },
    ]);
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('a refusal is said in the dialog, which stays', async () => {
    server.routes['PUT /settings'] = () => refusal(503, 'translation_unavailable');
    mount();
    fireEvent.click(await screen.findByRole('button', { name: say('messageTranslation.bar.translateTip') }));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: say('messageTranslation.optIn.turnOn') }));
    expect(await screen.findByText(say('messageTranslation.errors.translation_unavailable'))).toBeTruthy();
    expect(screen.getByRole('alertdialog')).toBeTruthy();
  });
});

describe('while it is on', () => {
  it('shows both languages; the visitor’s can be chosen, and goes back to automatic', async () => {
    server.settings['c-1'] = settingsOf();
    mount();
    await waitFor(() => expect(bar()?.textContent).toContain('German'));
    expect(bar()!.textContent).toContain('Turkish');

    let list = await menu(/Language your replies are translated into: German/);
    const rows = within(list).getAllByRole('menuitemradio');
    expect(rows).toHaveLength(21);
    expect(rows[0].textContent).toBe('Automatic (German)');
    expect(rows[0].getAttribute('aria-checked')).toBe('true');
    fireEvent.click(within(list).getByRole('menuitemradio', { name: 'Français' }));
    await waitFor(() => expect(bar()?.textContent).toContain('French'));

    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    list = await menu(/Language your replies are translated into: French/);
    fireEvent.click(within(list).getByRole('menuitemradio', { name: 'Automatic' }));
    await waitFor(() => expect(bar()?.textContent).toContain('German'));
    expect(server.of('PUT /settings').map((c) => c.body.visitor_language)).toEqual(['fr', null]);
  });

  it('the reading language is the member’s own, for all their chats', async () => {
    server.settings['c-1'] = settingsOf();
    mount();
    const list = await menu(/Language you read: Turkish/);
    expect(within(list).getByText(say('messageTranslation.bar.readingHint'))).toBeTruthy();
    fireEvent.click(within(list).getByRole('menuitemradio', { name: 'فارسی' }));
    await waitFor(() => expect(bar()?.textContent).toContain('Persian'));
    expect(server.of('PUT /reading-language').map((c) => c.body)).toEqual([{ workspace_id: 'ws-1', language: 'fa' }]);
    expect(server.of('PUT /settings')).toEqual([]);
  });

  describe('one text of a message or both', () => {
    /** A message of the thread, as both pages draw one. */
    function Message() {
      const texts = useOtherTexts();
      return (
        <TranslatedBubble
          message={{ body: 'Hallo' }}
          inbound={{ view: viewOf({ text: 'Merhaba' }), state: 'ready', canTranslate: true, translate: () => undefined }}
          both={texts.both} other={texts.has('m')} onToggle={() => texts.toggle('m')}
        >{(text, _written, below) => <p data-message={below ? 'below' : 'first'}>{text}</p>}</TranslatedBubble>
      );
    }
    const drawn = () => [...document.querySelectorAll('[data-message]')].map((p) => p.textContent);
    const choice = async () => within(await menu(/Language you read/)).getByRole('menuitemcheckbox', { name: say('messageTranslation.bar.bothTexts') });

    it('is both until the person says otherwise, and theirs alone, in every conversation and after a reload', async () => {
      server.settings['c-1'] = settingsOf();
      mount({}, <Message />);
      expect(drawn()).toEqual(['Merhaba', 'Hallo']);
      const box = await choice();
      expect(box.getAttribute('aria-checked')).toBe('true');
      fireEvent.click(box);
      await waitFor(() => expect(drawn()).toEqual(['Merhaba']));
      expect(await screen.findByRole('button', { name: say('messageTranslation.bubble.showOriginal') })).toBeTruthy();
      // It is the browser's to keep: nothing is saved for the others who answer here, and no language changes.
      expect(server.of('PUT /settings')).toEqual([]);
      expect(server.of('PUT /reading-language')).toEqual([]);

      cleanup();
      mount({}, <Message />);
      expect(drawn()).toEqual(['Merhaba']);
      cleanup();
      me.id = 'a-colleague-on-this-computer';
      mount({}, <Message />);
      expect(drawn()).toEqual(['Merhaba', 'Hallo']);

      cleanup();
      me.id = 'me';
      mount({}, <Message />);
      const again = await choice();
      expect(again.getAttribute('aria-checked')).toBe('false');
      fireEvent.click(again);
      await waitFor(() => expect(drawn()).toEqual(['Merhaba', 'Hallo']));
    });

    it('works in this tab where the browser keeps nothing, and follows the choice made in another tab', async () => {
      const blocked = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError'); });
      me.id = 'someone-private';
      server.settings['c-1'] = settingsOf();
      mount({}, <Message />);
      fireEvent.click(await choice());
      await waitFor(() => expect(drawn()).toEqual(['Merhaba']));
      blocked.mockRestore();
      act(() => {
        localStorage.setItem('inbox.translatedTexts.someone-private', 'both');
        window.dispatchEvent(new StorageEvent('storage', { key: 'inbox.translatedTexts.someone-private' }));
      });
      expect(drawn()).toEqual(['Merhaba', 'Hallo']);
    });
  });

  it('asks for the visitor’s language when it is not known', async () => {
    server.settings['c-1'] = settingsOf({ visitor_language: null, visitor_language_source: 'none' });
    mount();
    expect(await screen.findByText(say('messageTranslation.bar.unknown'))).toBeTruthy();
  });

  it('a change that is not saved is told, and the old language stays', async () => {
    server.settings['c-1'] = settingsOf();
    server.routes['PUT /settings'] = () => refusal(503, 'translation_unavailable');
    mount();
    fireEvent.click(within(await menu(/translated into: German/)).getByRole('menuitemradio', { name: 'Français' }));
    await waitFor(() => expect(toastSpy).toHaveBeenCalledWith(expect.objectContaining({ title: say('messageTranslation.bar.changeFailed'), variant: 'destructive' })));
    expect(bar()!.textContent).toContain('German');
  });

  it('is turned off in one click', async () => {
    server.settings['c-1'] = settingsOf();
    mount();
    fireEvent.click(await screen.findByRole('button', { name: say('messageTranslation.bar.turnOff') }));
    await waitFor(() => expect(bar()?.dataset.translationState).toBe('off'));
    expect(server.of('PUT /settings')[0].body).toMatchObject({ enabled: false });
  });
});

it('when it cannot be read, the bar says so and reads again on a click', async () => {
  server.routes['GET /settings'] = () => refusal(503, 'translation_unavailable');
  mount();
  await waitFor(() => expect(bar()?.dataset.translationState).toBe('error'));
  delete server.routes['GET /settings'];
  server.settings['c-1'] = settingsOf();
  fireEvent.click(screen.getByRole('button', { name: say('messageTranslation.bar.reload') }));
  await waitFor(() => expect(bar()?.dataset.translationState).toBe('on'));
});
