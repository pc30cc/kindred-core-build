// @vitest-environment node
/* eslint-disable @typescript-eslint/no-explicit-any -- the provider payloads and test doubles are intentionally untyped. */
/**
 * A list longer than a messenger can show on one screen: every entry of the
 * FAQ and every department stays reachable, page by page, and "back" is on
 * every page. The screens go through the provider clients' own keyboards,
 * which keep what the provider allows (10 rows on WhatsApp, 13 chips on
 * Instagram), and the taps through Core's callback handler.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { interactiveFromReplyMarkup } from '../../../channels/providers/whatsapp/client.js';
import { quickRepliesFromReplyMarkup } from '../../../channels/providers/instagram/client.js';

type Row = Record<string, any>;
const state = vi.hoisted(() => ({ qna: [] as Row[], queued: [] as Row[], departments: [] as Array<{ id: string; name: string }> }));

vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => ({
    from: (table: string) => {
      const api: Row = {
        select: () => api, eq: () => api, order: () => api,
        limit: async () => ({ data: table === 'ai_agent_qna' ? state.qna : [], error: null }),
      };
      return api;
    },
  }),
}));
vi.mock('../../../server/services/platformRegion.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/platformRegion.js')>()),
  getPlatformAllowedLocales: async () => ['en'],
}));
vi.mock('../../../server/services/plugins/state.js', () => ({
  getInstallation: async () => ({ id: 'inst-1', settings: {} }),
  getPlatformState: async () => ({ policy: {} }),
}));
vi.mock('../../../server/services/plugins/secrets.js', () => ({ hasPluginSecret: async () => true }));
vi.mock('../../../server/services/channels/integrations.js', () => ({ getIntegrationForInstallation: async () => ({ id: 'int-1' }) }));
vi.mock('../../../server/services/channels/providerActions.js', () => ({
  enqueueProviderActions: async (_config: unknown, job: { actions: Row[] }) => { state.queued.push(...job.actions); return true; },
}));
vi.mock('../../../server/services/calls/departments.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/calls/departments.js')>()),
  resolveWidgetVisibleDepartments: async () => state.departments,
}));

const { handleTelegramCallbackQuery } = await import('../../../server/services/channels/telegram/runtime.js');

/** The ids of the buttons the customer really sees. */
const shown: Record<string, (markup: Row) => string[]> = {
  telegram: (markup) => markup.inline_keyboard.flat().map((button: Row) => button.callback_data),
  whatsapp: (markup) => {
    const action = interactiveFromReplyMarkup('List', markup)?.action as Row;
    return (action.buttons ? action.buttons.map((button: Row) => button.reply) : action.sections[0].rows).map((row: Row) => row.id);
  },
  instagram: (markup) => (quickRepliesFromReplyMarkup(markup) ?? []).map((chip) => String(chip.payload)),
};
async function tap(provider: string, data: string): Promise<string[]> {
  state.queued = [];
  await handleTelegramCallbackQuery({} as never, {
    workspaceId: 'ws-1',
    provider,
    update: { callback_query: { id: 'cb-1', data, from: { language_code: 'en' }, message: { message_id: 5, chat: { id: '4242' } } } },
  });
  return shown[provider](state.queued.find((action) => action.kind === 'edit_message')!.replyMarkup);
}

/** Every page from the first on, by its "next" button. */
async function pages(provider: string, first: string, next: RegExp): Promise<string[][]> {
  const seen: string[][] = [];
  for (let data: string | undefined = first; data && seen.length < 20;) {
    const buttons = await tap(provider, data);
    seen.push(buttons);
    const page = seen.length;
    data = buttons.find((button) => next.exec(button)?.[1] === String(page));
  }
  return seen;
}

beforeEach(() => {
  state.qna = [];
  state.departments = [];
});

describe.each(['whatsapp', 'instagram', 'telegram'])('a long list on %s', (provider) => {
  it.each([1, 9, 10, 12, 13, 25, 60])('every one of %i FAQ entries can be opened, and every page goes back', async (count) => {
    state.qna = Array.from({ length: count }, (_, i) => ({ id: `q${i}`, question: `Question ${i}`, answer: 'Answer', locale: 'en' }));
    const all = await pages(provider, 'tg:faq', /^tg:faq:p:(\d+)$/);
    for (const page of all) expect(page).toContain('tg:menu');
    const entries = all.flat().filter((id) => id.startsWith('tg:faq:') && !id.startsWith('tg:faq:p:'));
    expect(entries).toHaveLength(count);
    expect(new Set(entries).size).toBe(count);
    // The previous page is one tap away too.
    if (all.length > 1) expect(all[1]).toContain('tg:faq:p:0');
  });

  it.each([2, 10, 13, 30])('every one of %i departments can be picked', async (count) => {
    state.departments = Array.from({ length: count }, (_, i) => ({ id: `7a0e7f1e-0000-4000-8000-0000000000${String(i).padStart(2, '0')}`, name: `Team ${i}` }));
    const all = await pages(provider, 'tg:dept', /^tg:dept:p:(\d+)$/);
    const picked = all.flat().filter((id) => !id.startsWith('tg:dept:p:'));
    expect(picked).toEqual(state.departments.map((department) => `tg:dept:${department.id}`));
  });
});

describe('a list that fits', () => {
  it('is one screen, without page buttons or a page number', async () => {
    state.qna = Array.from({ length: 9 }, (_, i) => ({ id: `q${i}`, question: `Question ${i}`, answer: 'Answer', locale: 'en' }));
    expect(await tap('whatsapp', 'tg:faq')).toHaveLength(10);
    expect(state.queued.find((action) => action.kind === 'edit_message')?.text).not.toMatch(/\(1\/\d+\)/);
    state.qna.push({ id: 'q9', question: 'One more', answer: 'Answer', locale: 'en' });
    await tap('whatsapp', 'tg:faq');
    expect(state.queued.find((action) => action.kind === 'edit_message')?.text).toMatch(/\(1\/2\)/);
  });
});

describe('a question tapped after the list changed', () => {
  const entry = (n: number) => ({ id: `7a0e7f1e-0000-4000-8000-00000000000${n}`, question: `Question ${n}`, answer: `Answer ${n}`, locale: 'en' });
  const screen = async (data: string) => {
    await tap('telegram', data);
    return String(state.queued.find((action) => action.kind === 'edit_message')!.text);
  };

  it('opens the question that was on the button', async () => {
    state.qna = [entry(1), entry(2), entry(3)];
    const [first, second] = await tap('telegram', 'tg:faq');
    // Telegram drops a button whose payload is over 64 bytes.
    expect(Buffer.byteLength(second)).toBeLessThanOrEqual(64);
    // Edited since: the newest change comes first, and one is gone.
    state.qna = [entry(4), entry(3), entry(2)];
    expect(await screen(second)).toBe('<b>Question 2</b>\n\nAnswer 2');
    // The one that is gone: the list. A button from before that names a place: what is there now.
    expect(await screen(first)).toContain('Frequently asked questions');
    expect(await screen('tg:faq:1')).toBe('<b>Question 3</b>\n\nAnswer 3');
    expect(await screen('tg:faq:7')).toContain('Frequently asked questions');
  });
});
