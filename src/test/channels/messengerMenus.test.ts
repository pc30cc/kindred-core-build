// @vitest-environment node
/**
 * The bot's menu on the messengers that are not Telegram: a button of
 * WhatsApp or Instagram is read for what it says, a department is chosen on
 * the chat it was asked in, X (no buttons at all) is never asked anything by
 * button, and an away text is the plugin's own on every one of them. And the
 * files of an album, which are fetched side by side.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ServerConfig } from '../../../server/config.js';
import { botProvider } from '../../../shared/channels/botProviders';
import { createFakeServiceDb, fakeServiceClient, type FakeServiceDb, type Row } from '../conversations/fakeServiceDb';

const holder = vi.hoisted(() => ({ db: null as unknown }));
vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeServiceClient(holder.db as FakeServiceDb) }));
const departments = vi.hoisted(() => ({ visible: [] as Array<{ id: string; name: string }> }));
vi.mock('../../../server/services/calls/departments.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/calls/departments.js')>()),
  resolveWidgetVisibleDepartments: async () => departments.visible,
}));
vi.mock('../../../server/services/platformRegion.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/platformRegion.js')>()),
  getPlatformAllowedLocales: async () => ['en'],
}));
const routed = vi.hoisted(() => vi.fn(async () => ({ outcome: 'assigned_auto', assignedTo: 'ali' })));
vi.mock('../../../server/services/chatRouting.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/chatRouting.js')>()),
  routeConversationToOperator: routed,
}));

const { normalizeTelegramUpdate, pressedButtonAsMessage } = await import('../../../server/services/channels/telegram/normalize.js');
const { whatsappToBotUpdates } = await import('../../../server/services/channels/whatsapp/toBotUpdate.js');
const { instagramToBotUpdates } = await import('../../../server/services/channels/instagram/toBotUpdate.js');
const { handleTelegramCallbackQuery, isTelegramMenuInput } = await import('../../../server/services/channels/telegram/runtime.js');
const { resolveDepartmentPickerScreen } = await import('../../../server/services/channels/telegram/departmentPicker.js');
const { locksWritingWhenAway, parseTelegramSettings, resolveCommandLabel, resolveLocalizedMessage } =
  await import('../../../server/services/channels/telegram/settings.js');
const { buildOfflineScreen, buildReplyKeyboard, matchReplyKeyboardCommand } =
  await import('../../../server/services/channels/telegram/menu.js');
const { resolveHandoffAckMessage } = await import('../../../server/services/ai-agent/engine/helpers.js');
const { getOperation, requestProviderOperation } = await import('../../../server/services/channels/operations.js');
const { clearPluginPauseCache } = await import('../../../server/services/plugins/pause.js');
const { interactiveFromReplyMarkup } = await import('../../../channels/providers/whatsapp/client.js');
const { quickRepliesFromReplyMarkup } = await import('../../../channels/providers/instagram/client.js');

const WS = 'ws-1';
const config = { selfHostBillingUnlimited: true, pluginSecretsMasterKey: 'a'.repeat(64) } as ServerConfig;
const settings = parseTelegramSettings({});

let db: FakeServiceDb;
const rows = (table: string): Row[] => (db.tables[table] ??= []);

function connected(provider: string, stored: Row = {}): void {
  rows('workspace_plugin_installations').push({ id: 'inst', workspace_id: WS, plugin_id: provider, instance_key: 'default', status: 'installed', settings: stored });
  rows('channel_integrations').push({ id: 'int-1', provider, workspace_id: WS, installation_id: 'inst', status: 'connected', created_at: '2026-01-01T00:00:00Z' });
  rows('plugin_secrets').push({ installation_id: 'inst', secret_key: `${provider}_credential` });
  rows('conversations').push({
    id: 'c-1', workspace_id: WS, status: 'open', updated_at: '2026-01-01T00:00:00Z',
    metadata: { channel: provider, channel_chat_id: '55', channel_thread_key: `${provider}:int-1:55` },
  });
}

beforeEach(() => {
  db = createFakeServiceDb();
  holder.db = db;
  departments.visible = [{ id: 'sales', name: 'Sales' }, { id: 'help', name: 'Support' }];
  clearPluginPauseCache();
  routed.mockClear();
});

describe('a pressed button of WhatsApp or Instagram', () => {
  const whatsapp = (interactive: Row) => whatsappToBotUpdates({
    entry: [{ changes: [{ value: { messages: [{ from: '55', id: 'wamid.1', timestamp: '1700000000', type: 'interactive', interactive }] } }] }],
  })[0];
  const said = (update: Record<string, unknown>, provider: string) => {
    const message = normalizeTelegramUpdate(pressedButtonAsMessage(update, provider) as never, { workspaceId: WS, integrationId: 'int-1', provider });
    return message && 'text' in message ? message.text : null;
  };

  it('is what its label says', () => {
    expect(said(whatsapp({ type: 'button_reply', button_reply: { id: 'payload-7', title: 'Track my order' } }), 'whatsapp')).toBe('Track my order');
    expect(said(instagramToBotUpdates({
      entry: [{ messaging: [{ sender: { id: '55' }, recipient: { id: '1' }, timestamp: 1700000000000, postback: { mid: 'm-1', title: 'Opening hours', payload: 'HOURS' } }] }],
    })[0], 'instagram')).toBe('Opening hours');
  });

  it('of the menu keyboard keeps its whole label, which WhatsApp cut to 20 characters, so its screen opens', async () => {
    connected('whatsapp', { commands: { start: 'Start again from the main menu' } });
    const label = 'Start again from the main menu';
    const text = said(whatsapp({ button_reply: { id: label, title: label.slice(0, 20) } }), 'whatsapp');
    expect(text).toBe(label);
    expect(await isTelegramMenuInput(config, { provider: 'whatsapp', workspaceId: WS, text })).toBe(true);
    expect(await isTelegramMenuInput(config, { provider: 'whatsapp', workspaceId: WS, text: label.slice(0, 20) })).toBe(false);
  });

  it.each(['en', 'tr', 'fa'] as const)('of the menu keyboard opens its screen in every language, though Meta shows 20 characters of it (%s)', (locale) => {
    const all = parseTelegramSettings({ menu: { faqEnabled: true, guidesEnabled: true } });
    const keys = ['guides', 'faq', 'new'];
    const keyboard = buildReplyKeyboard(all, locale);
    const { action } = interactiveFromReplyMarkup('Menu', keyboard) as { action: { buttons: Array<{ reply: { id: string; title: string } }> } };
    expect(action.buttons.map(({ reply }) => matchReplyKeyboardCommand(all, said(whatsapp({ button_reply: reply }), 'whatsapp')!))).toEqual(keys);
    const chips = quickRepliesFromReplyMarkup(keyboard) as Array<{ title: string; payload: string }>;
    expect(chips.map(({ title, payload }) => matchReplyKeyboardCommand(all, said(instagramToBotUpdates({
      entry: [{ messaging: [{ sender: { id: '55' }, timestamp: 1700000000000, message: { mid: 'm', text: title, quick_reply: { payload } } }] }],
    })[0], 'instagram')!))).toEqual(keys);
  });

  it('of a message template is its label, though its hidden value begins like it', () => {
    for (const [title, id] of [['No', 'No-Button-Payload'], ['Prices', 'Prices_2026_v2']]) {
      expect(said(whatsapp({ button_reply: { id, title } }), 'whatsapp')).toBe(title);
    }
  });

  it('of one of our screens stays a press, and so does every press of Telegram and Bale', () => {
    const ours = whatsapp({ button_reply: { id: 'tg:dept:sales', title: 'Sales' } });
    expect(pressedButtonAsMessage(ours, 'whatsapp')).toBe(ours);
    const press = { update_id: 1, callback_query: { id: 'q', data: 'old-button', message: {} } };
    expect(pressedButtonAsMessage(press, 'telegram')).toBe(press);
    expect(pressedButtonAsMessage(press, 'bale')).toBe(press);
    const written = { update_id: 2, message: { text: 'Hello' } };
    expect(pressedButtonAsMessage(written, 'whatsapp')).toBe(written);
  });
});

describe('the keyboard under the customer’s text field', () => {
  it('works after its words were changed: the customer has the old one until the bot writes again', async () => {
    connected('telegram');
    for (const [label, key] of [['📚 مقالات راهنما', 'guides'], ['❓ سوالات متداول', 'faq'], ['📚 مقاله‌های راهنما', 'guides'], ['❓ پرسش‌های متداول', 'faq'],
      ['❓ Sıkça sorulan sorular', 'faq'], ['🆕 Yeni görüşme başlat', 'new'], ['🆕 Yeni sohbet başlat', 'new'], ['❓ Sık sorulan sorular', 'faq'],
      ['❓ Frequently asked questions', 'faq'], ['🆕 Start a new conversation', 'new'], ['🆕 New conversation', 'new']]) {
      expect(matchReplyKeyboardCommand(settings, label), label).toBe(key);
      expect(await isTelegramMenuInput(config, { provider: 'telegram', workspaceId: WS, text: label }), label).toBe(true);
    }
  });

  it('works after an entry was switched off: the press is no message to the team', () => {
    const off = parseTelegramSettings({ menu: { faqEnabled: false, guidesEnabled: false } });
    expect(JSON.stringify(buildReplyKeyboard(off, 'en'))).not.toContain(resolveCommandLabel(off, 'en', 'faq', 'en'));
    expect(matchReplyKeyboardCommand(off, resolveCommandLabel(off, 'en', 'faq', 'en'))).toBe('faq');
  });

  it.each(['en', 'tr', 'fa'] as const)('has a hint in it that ends where a sentence or a word ends (%s)', (locale) => {
    const hint = String(buildReplyKeyboard(settings, locale).input_field_placeholder);
    expect(hint.length).toBeLessThanOrEqual(64);
    const whole = resolveLocalizedMessage(settings, locale, 'menuHint', locale);
    if (hint !== whole) expect(whole.slice(hint.replace(/…$/, '').length)).toMatch(/^[\s.!?؟;؛—–]/);
  });

  it('has the start of a long away text in it, up to the last sentence that fits', () => {
    const away = (offlineInputHint: string) => buildOfflineScreen(parseTelegramSettings({ locales: { en: { offlineInputHint } } }), 'en', 'en', { locked: false }).replyMarkup.input_field_placeholder;
    expect(away('We are closed. '.repeat(4) + 'Please come back in the morning.')).toBe('We are closed. We are closed. We are closed. We are closed');
    expect(away('Closed. Please come back tomorrow morning between nine and twelve o’clock')).toBe('Closed. Please come back tomorrow morning between nine and…');
    expect(away('Closed until nine')).toBe('Closed until nine');
    // A flower is two characters long: never half of one, which the database refuses.
    expect(away('🌸'.repeat(40))).toBe(`${'🌸'.repeat(31)}…`);
  });
});

const changes = () => db.rpcs.filter((call) => call.fn === 'patch_conversation_metadata');

describe('the department question', () => {
  const ask = (provider: string) => resolveDepartmentPickerScreen(config, { provider, settings, workspaceId: WS, conversationId: 'c-1', locale: 'en' });
  /** As migration 135 does: the new metadata, or nothing where there is no such conversation. */
  const patchesMetadata = () => {
    db.rpc = (fn, args) => {
      const row = fn === 'patch_conversation_metadata' ? rows('conversations').find((one) => one.id === args.p_conversation_id) : null;
      if (!row) return { data: null, error: null };
      row.metadata = { ...(row.metadata as Row), ...(args.p_patch as Row) };
      return { data: row.metadata, error: null };
    };
  };

  it.each(['bale', 'whatsapp', 'instagram'])('is stored on the very chat it was answered in (%s)', async (provider) => {
    connected(provider);
    rows('plugin_secrets')[0].secret_key = botProvider(provider).secretKeys.live;
    // The same chat id on another account is another conversation.
    rows('conversations').push({ ...rows('conversations')[0], id: 'c-2', updated_at: '2026-02-01T00:00:00Z', metadata: { channel_thread_key: 'telegram:int-1:55' } });
    await handleTelegramCallbackQuery(config, {
      workspaceId: WS, provider,
      update: { callback_query: { id: 'q', data: 'tg:dept:sales', from: { language_code: 'en' }, message: { message_id: 9, chat: { id: '55' } } } },
    });
    expect(changes()).toHaveLength(1);
    expect(JSON.stringify(changes()[0].args)).toContain('c-1');
    expect(JSON.stringify(changes()[0].args)).toContain('"department_id":"sales"');
  });

  describe('whose answer comes late', () => {
    const said = () => rows('channel_jobs').flatMap((job) => (job.payload as { actions: Array<{ text?: string }> }).actions).map((action) => action.text ?? '').join('\n');
    const answer = (from: Row = {}, chat = '55', data = 'tg:dept:sales') => handleTelegramCallbackQuery(config, {
      workspaceId: WS, provider: 'whatsapp',
      update: { callback_query: { id: 'q', data, from: { language_code: 'en', ...from }, message: { message_id: 9, chat: { id: chat } } } },
    });
    const chat = () => rows('conversations')[0];

    beforeEach(() => {
      connected('whatsapp');
      rows('plugin_secrets')[0].secret_key = botProvider('whatsapp').secretKeys.live;
      Object.assign(chat(), { contact_id: 'sara', metadata: { ...(chat().metadata as Row), channel_integration_id: 'int-1' } });
      rows('contacts').push({ id: 'sara', workspace_id: WS, metadata: { channel: 'whatsapp', channel_user_ref: 'US.1349' } });
      patchesMetadata();
    });

    it('after a colleague resolved the chat is stored and confirmed', async () => {
      chat().status = 'resolved';
      await answer();
      expect(chat().metadata).toMatchObject({ department_id: 'sales', department_pending: 'false' });
      expect(said()).toContain('Sales');
    });

    it('from a customer who hides the number since is stored on their chat', async () => {
      await answer({ user_ref: 'US.1349' }, 'US.1349');
      expect(chat().metadata).toMatchObject({ department_id: 'sales' });
      expect(said()).toContain('Sales');
    });

    it('from somebody else’s id is stored nowhere', async () => {
      await answer({ user_ref: 'US.2' }, 'US.2');
      expect(chat().metadata).not.toHaveProperty('department_id');
    });

    it('when the chat is over promises nobody: the menu asks the customer to write', async () => {
      chat().status = 'closed';
      await answer({ user_ref: 'US.1349' });
      expect(changes()).toEqual([]);
      expect(said()).toContain(resolveLocalizedMessage(settings, 'en', 'menuHint', 'en').slice(0, 20));
      expect(said()).not.toContain('Connected to');
    });

    it.each(['tg:dept', 'tg:dept:sales'])('when no department is left brings the menu, not silence (%s)', async (tapped) => {
      departments.visible = [];
      await answer({}, '55', tapped);
      expect(changes()).toEqual([]);
      expect(said()).toContain(resolveLocalizedMessage(settings, 'en', 'menuHint', 'en').slice(0, 20));
    });
  });

  describe('decides whose chat it is', () => {
    const chat = () => rows('conversations')[0];
    const choose = () => handleTelegramCallbackQuery(config, {
      workspaceId: WS, provider: 'whatsapp',
      update: { callback_query: { id: 'q', data: 'tg:dept:sales', from: { language_code: 'en' }, message: { message_id: 9, chat: { id: '55' } } } },
    });

    beforeEach(() => {
      connected('whatsapp');
      rows('plugin_secrets')[0].secret_key = botProvider('whatsapp').secretKeys.live;
      patchesMetadata();
    });

    it('so nobody is given it before the answer, for two minutes at most', async () => {
      const asked = Date.now();
      await ask('whatsapp');
      expect(chat().metadata).toMatchObject({ department_pending: 'true', routing_pending: true });
      const [wait] = db.rpcs.filter(({ fn }) => fn === 'chat_routing_defer_prechat');
      expect(Math.round((Date.parse(String(wait.args.p_deadline)) - asked) / 60_000)).toBe(2);

      await choose();
      expect(chat().metadata).toMatchObject({ department_id: 'sales' });
      expect(routed).toHaveBeenCalledWith(config, { workspaceId: WS, conversationId: 'c-1' });
    });

    it('unless somebody has it already', async () => {
      chat().assigned_to = 'ali';
      await ask('whatsapp');
      await choose();
      expect(chat().metadata).toMatchObject({ department_id: 'sales' });
      expect(chat().metadata).not.toHaveProperty('routing_pending');
      expect(routed).not.toHaveBeenCalled();
    });
  });

  it('is asked once where there are buttons', async () => {
    connected('whatsapp');
    expect((await ask('whatsapp'))?.replyMarkup).toBeTruthy();
    expect(JSON.stringify(changes())).toContain('department_pending');
  });

  it('is never asked on X, and the chat does not wait for an answer', async () => {
    connected('x');
    expect(await ask('x')).toBeNull();
    expect(changes()).toEqual([]);
    // One department needs no question, on X either.
    departments.visible = [{ id: 'sales', name: 'Sales' }];
    expect(await ask('x')).toBeNull();
    expect(JSON.stringify(changes())).toContain('"department_id":"sales"');
  });
});

describe('a list longer than one screen', () => {
  type Shown = { text: string; buttons: Array<{ title: string; data: string }>; opensWith?: string };

  /** The screen as the messenger shows it, after Meta's own limits. */
  function shown(provider: string, text: string, markup: Row): Shown {
    if (provider === 'instagram') {
      const chips = (quickRepliesFromReplyMarkup(markup) ?? []) as Array<{ title: string; payload: string }>;
      return { text, buttons: chips.map(({ title, payload }) => ({ title, data: payload })) };
    }
    if (provider !== 'whatsapp') {
      const buttons = (markup.inline_keyboard as Array<Array<{ text: string; callback_data: string }>>).flat();
      return { text, buttons: buttons.map((button) => ({ title: button.text, data: button.callback_data })) };
    }
    const { action } = interactiveFromReplyMarkup(text, markup) as {
      action: { button?: string; sections?: Array<{ rows: Array<{ id: string; title: string }> }>; buttons?: Array<{ reply: { id: string; title: string } }> };
    };
    const entries = action.sections?.[0].rows ?? (action.buttons ?? []).map(({ reply }) => reply);
    return { text, buttons: entries.map(({ id, title }) => ({ title, data: id })), opensWith: action.button };
  }

  /** What a tap brings: the screen the bot sends. */
  async function tap(provider: string, data: string): Promise<Shown> {
    db.tables.channel_jobs = [];
    await handleTelegramCallbackQuery(config, {
      workspaceId: WS, provider,
      update: { callback_query: { id: 'q', data, from: { language_code: 'en' }, message: { message_id: 9, chat: { id: '55' } } } },
    });
    const actions = rows('channel_jobs').flatMap((job) => (job.payload as { actions: Row[] }).actions);
    const screen = actions.find((action) => action.reply_markup)!;
    return shown(provider, String(screen.text), screen.reply_markup as Row);
  }

  const everyPage = async (provider: string, data: string): Promise<Shown[]> => {
    const pages = [await tap(provider, data)];
    for (;;) {
      const next = pages[pages.length - 1].buttons.find((button) => button.title.startsWith('Next'));
      if (!next) return pages;
      pages.push(await tap(provider, next.data));
    }
  };

  function withMenu(provider: string): void {
    connected(provider, { menu: { faqEnabled: true, guidesEnabled: true } });
    rows('plugin_secrets')[0].secret_key = botProvider(provider).secretKeys.live;
  }

  it.each(['telegram', 'bale', 'whatsapp', 'instagram'])('has every question, and the way back on every page (%s)', async (provider) => {
    withMenu(provider);
    db.tables.ai_agent_qna = Array.from({ length: 45 }, (_, n) => ({
      id: `q-${n}`, workspace_id: WS, enabled: true, locale: 'en', updated_at: '2026-01-01', question: `Question ${n + 1}: may I change my delivery address?`, answer: `Answer ${n + 1}`,
    }));
    const pages = await everyPage(provider, 'tg:faq');
    const questions = pages.flatMap((page) => page.buttons.filter(({ data }) => data.startsWith('tg:faq:q:')));
    expect(questions.map(({ data }) => data)).toEqual(Array.from({ length: 45 }, (_, n) => `tg:faq:q:q-${n}`));
    for (const page of pages) {
      expect(page.buttons.length).toBeLessThanOrEqual(botProvider(provider).maxButtonsPerScreen);
      expect(page.buttons.at(-1)).toMatchObject({ data: 'tg:menu' });
      // Whole on the button, or in the text above it under the same number.
      for (const { title, data } of page.buttons.filter((button) => questions.includes(button))) {
        const number = Number(data.split('q-')[1]) + 1;
        expect(title).toMatch(new RegExp(`^${number}\\. Question`));
        expect(`${title}\n${page.text}`).toContain(`${number}. Question ${number}: may I change my delivery address?`);
      }
    }
    // From an answer back to the page it was opened on.
    const last = await tap(provider, 'tg:faq:q:q-44');
    expect(last.text).toContain('Answer 45');
    expect(last.buttons[0].data).toBe(`tg:faq:p:${pages.length - 1}`);
  });

  it('opens the question that was pressed, whatever the workspace wrote since', async () => {
    withMenu('telegram');
    const written = (id: string, updated_at: string) => ({
      id, workspace_id: WS, enabled: true, locale: 'en', updated_at, question: `About ${id}?`, answer: `All about ${id}.`,
    });
    db.tables.ai_agent_qna = [written('delivery', '2026-01-02'), written('returns', '2026-01-01')];
    const { buttons: [delivery, returns] } = await tap('telegram', 'tg:faq');
    db.tables.ai_agent_qna = [written('returns', '2026-01-04'), written('payment', '2026-01-03'), written('delivery', '2026-01-02')];
    expect((await tap('telegram', delivery.data)).text).toContain('All about delivery.');
    expect((await tap('telegram', returns.data)).text).toContain('All about returns.');
    // Gone since: the list. And a button from when they went by their place.
    db.tables.ai_agent_qna.shift();
    expect((await tap('telegram', returns.data)).buttons.map(({ title }) => title)).toEqual(['1. About payment?', '2. About delivery?', expect.any(String)]);
    expect((await tap('telegram', 'tg:faq:1')).text).toContain('All about delivery.');
  });

  it.each(['telegram', 'whatsapp', 'instagram'])('has no half of an emoji where a text was cut: the database takes no job with one (%s)', async (provider) => {
    withMenu(provider);
    // An emoji is two characters long, so each cut meets one of these two in its middle.
    const long = (first: string) => `${first}${'🌸'.repeat(4000)}`;
    db.tables.ai_agent_qna = ['', 'a'].map((first, n) => ({
      id: `q-${n}`, workspace_id: WS, enabled: true, locale: 'en', updated_at: '2026-01-01', question: long(first), answer: long(first),
    }));
    db.tables.knowledge_base_articles = ['', 'a'].flatMap((first, n) => [
      { id: `whole-${n}`, workspace_id: WS, status: 'published', locale: 'en', updated_at: '2026-01-01', title: long(first), excerpt: '', content: `<p>${long(first)}</p>` },
      { id: `short-${n}`, workspace_id: WS, status: 'published', locale: 'en', updated_at: '2026-01-01', title: 'x', excerpt: long(first), content: '' },
    ]);
    for (const data of ['tg:faq', 'tg:faq:0', 'tg:faq:1', 'tg:kb', ...['whole', 'short'].flatMap((id) => [`tg:kb:a:${id}-0`, `tg:kb:a:${id}-1`])]) {
      await tap(provider, data);
      const [sent] = rows('channel_jobs').map((job) => JSON.stringify(job.payload));
      expect(sent, data).toContain('🌸🌸🌸');
      expect(sent, data).not.toMatch(/\\ud[89a-f]/);
    }
  });

  it('opens an article as it was written, without the marks of its HTML', async () => {
    withMenu('telegram');
    const article = (id: string, content: string) => ({
      id, workspace_id: WS, status: 'published', locale: 'en', updated_at: '2026-01-01', title: 'Terms & prices', excerpt: '', content,
    });
    db.tables.knowledge_base_articles = [
      article('a-1', '<h2>Terms &amp; Conditions</h2><p>Dial&nbsp;<strong>*780*1#</strong> or write to my_shop@example.com.</p><ul><li><p>5 &lt; 10</p></li></ul>'),
      article('a-2', '# Prices\n\n**Free** for [everybody](https://example.com)'),
    ];
    expect((await tap('telegram', 'tg:kb:a:a-1')).text)
      .toBe('<b>Terms &amp; prices</b>\n\nTerms &amp; Conditions\nDial *780*1# or write to my_shop@example.com.\n• 5 &lt; 10');
    // Markdown, as older articles are written.
    expect((await tap('telegram', 'tg:kb:a:a-2')).text).toBe('<b>Terms &amp; prices</b>\n\nPrices\n\nFree for everybody');
  });

  it('fits on one screen where it can', async () => {
    withMenu('whatsapp');
    db.tables.ai_agent_qna = Array.from({ length: 9 }, (_, n) => ({
      id: `q-${n}`, workspace_id: WS, enabled: true, locale: 'en', updated_at: '2026-01-01', question: `Question ${n + 1}?`, answer: 'x',
    }));
    const [page, ...more] = await everyPage('whatsapp', 'tg:faq');
    expect(more).toEqual([]);
    expect(page.buttons).toHaveLength(10);
  });

  it('of departments has every one of them too', async () => {
    withMenu('whatsapp');
    departments.visible = Array.from({ length: 14 }, (_, n) => ({ id: `d-${n}`, name: `Team ${n}` }));
    const pages = await everyPage('whatsapp', 'tg:dept');
    expect(pages.flatMap((page) => page.buttons).filter(({ data }) => data.startsWith('tg:dept:d-'))).toHaveLength(14);
    // Short names stand on their buttons, so the text does not list them.
    expect(pages[0].text).not.toContain('Team 1');
    await tap('whatsapp', 'tg:dept:d-13');
    expect(JSON.stringify(changes())).toContain('"department_id":"d-13"');
  });

  it('is opened on WhatsApp by a button in the customer’s language, without the emoji Meta refuses there', async () => {
    withMenu('whatsapp');
    db.tables.ai_agent_qna = Array.from({ length: 4 }, (_, n) => ({
      id: `q-${n}`, workspace_id: WS, enabled: true, locale: 'en', updated_at: '2026-01-01', question: `Question ${n + 1}?`, answer: 'x',
    }));
    expect((await tap('whatsapp', 'tg:faq')).opensWith).toBe('Common questions');
    departments.visible = Array.from({ length: 4 }, (_, n) => ({ id: `d-${n}`, name: `Team ${n}` }));
    for (const [locale, words] of [['en', 'Choose a department'], ['tr', 'Departman seçin'], ['fa', 'انتخاب بخش']]) {
      const screen = await resolveDepartmentPickerScreen(config, { provider: 'whatsapp', settings, workspaceId: WS, conversationId: 'c-1', locale });
      expect(shown('whatsapp', screen!.text, screen!.replyMarkup as Row).opensWith).toBe(words);
    }
    // A job from before the words were sent along.
    expect(interactiveFromReplyMarkup('x', { inline_keyboard: [1, 2, 3, 4].map((n) => [{ text: `${n}`, callback_data: `${n}` }]) })).toMatchObject({ action: { button: 'Menu' } });
  });
});

describe('X has no menu', () => {
  it('a command or a label written there is a message like any other', async () => {
    connected('x');
    connected('telegram');
    for (const text of ['/start', resolveCommandLabel(settings, 'en', 'start', 'en')]) {
      expect(await isTelegramMenuInput(config, { provider: 'x', workspaceId: WS, text })).toBe(false);
    }
    expect(await isTelegramMenuInput(config, { provider: 'telegram', workspaceId: WS, text: '/start' })).toBe(true);
  });

  it('and so its away message never says that writing is closed', () => {
    const locked = parseTelegramSettings({ menu: { lockWhenOffline: true } });
    expect(locksWritingWhenAway(locked, 'telegram')).toBe(true);
    expect(locksWritingWhenAway(locked, 'x')).toBe(false);
    expect(locksWritingWhenAway(settings, 'telegram')).toBe(false);
  });
});

describe('the AI hands over while nobody is there', () => {
  it.each(['telegram', 'bale', 'whatsapp', 'instagram', 'x'])('with the plugin’s own away text (%s)', async (provider) => {
    connected(provider, { locales: { en: { offlineNotice: 'We are away until nine.' } } });
    const text = await resolveHandoffAckMessage(config, WS, 'en', true, 'Connecting you to a colleague', 'c-1');
    expect(text).toBe(resolveLocalizedMessage(
      parseTelegramSettings({ locales: { en: { offlineNotice: 'We are away until nine.' } } }), 'en', 'offlineNotice', 'en',
    ));
    expect(text).toContain('We are away until nine.');
  });
});

describe('what a queued request may hold', () => {
  const TOKEN = '123456789:AAHfiqksKZ8WmR2zSjiQ7_v4TMAKdiHm9T0';
  const ask = (request: Record<string, unknown>) => requestProviderOperation(config, {
    provider: 'bale', operation: 'media_fetch', workspaceId: WS, integrationId: 'int-1', installationId: null, request,
  });

  it('never a credential of ours', async () => {
    await expect(ask({ message_id: 'm-1', note: TOKEN })).rejects.toThrow('credential');
    expect(rows('channel_provider_operations')).toEqual([]);
  });

  it('but an id the messenger gave a file, even one written like a token', async () => {
    await ask({ message_id: 'm-1', attachments: [{ file_id: TOKEN, kind: 'photo' }] });
    expect(rows('channel_provider_operations')).toMatchObject([{ request: { attachments: [{ file_id: TOKEN }] } }]);
  });
});

describe('the pictures of an album', () => {
  it('are all fetched, each for its own message', async () => {
    const fetchFor = (messageId: string) => requestProviderOperation(config, {
      provider: 'telegram', operation: 'media_fetch', workspaceId: WS, integrationId: 'int-1', installationId: 'inst', request: { message_id: messageId },
    });
    const operations = [await fetchFor('m-1'), await fetchFor('m-2')];
    expect(rows('channel_jobs').filter((job) => job.job_type === 'provider_operation')).toHaveLength(2);
    // The database allows one open operation of a kind per integration_id, so
    // these leave it empty, and whoever reads one still learns the account.
    expect(rows('channel_provider_operations').map((row) => row.integration_id)).toEqual([null, null]);
    for (const { id } of operations) expect((await getOperation(config, id))?.integration_id).toBe('int-1');
  });
});
