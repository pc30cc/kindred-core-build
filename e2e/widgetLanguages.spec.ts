/**
 * The chat widget in its twenty visitor languages (docs/visitor-widget/P2A.md
 * §12), real Chromium, the files a build ships, the API in memory:
 *
 *   · every language in every template, on a 320 px phone and a tablet (every
 *     width with WIDGET_MATRIX=full, harness/layoutMatrix.ts): the page speaks
 *     it, no button, label, tab or heading is cut off, and in the languages of
 *     another script nothing on it is left in Latin letters but names;
 *   · a first paint in a language brings that language's one file and no other,
 *     and Persian, Arabic and Urdu each read in their own faces;
 *   · the visitor's choice: at once, in the thread they are in, without losing
 *     what they wrote, chose or are sending, and on the next page too;
 *   · what fails (the config, the language's file, the browser's storage)
 *     changes nothing on screen;
 *   · without a list, the widget asks for exactly what it asked for before.
 *
 * SHOTS_DIR=<folder> keeps a picture of every language and view.
 */
import { test, expect, type Browser, type Page } from '@playwright/test';
import path from 'node:path';
import { VISITOR_LANGUAGE_IDS, visitorLanguage } from '../shared/visitorLanguages';
import { atOnce, buildWidgets, cutWords, DEMO_FLOW, DEMO_FORM, DEMO_SHOP, demoThread, LanguageSite, word, wordsOf, WS, type LanguageBuild, type SiteOptions } from './harness/languageWidget';
import { callInvitation, ChatCallPage, standInCallWidget } from './harness/chatCall';
import { CHAT_TEMPLATES as TEMPLATES, CHAT_WIDTHS, faultLine, recordFit, type Fault } from './harness/layoutMatrix';
import { resolveChromium } from './harness/widgetHarness';
import { TicketServer } from '../src/test/widget/tickets/ticketServer';
import { leftoverWords } from './harness/leftoverWords';

test.use({ launchOptions: { executablePath: resolveChromium() } });
const WAIT = 10_000;

const builds = new Map<string, LanguageBuild>();
/** The edition's own build (the `intl` skins are RESPOK's), made once. */
function buildFor(template: string): LanguageBuild {
  const brand = template.includes('intl') ? 'respok' : 'iran';
  if (!builds.has(brand)) builds.set(brand, buildWidgets(brand));
  return builds.get(brand)!;
}
test.afterAll(() => { for (const b of builds.values()) b.cleanup(); });

const PHONE = { width: 320, height: 640 };
const row = (id: string, status = 'open') => ({ id, status, preview: 'Thank you', unreadCount: status === 'open' ? 2 : 0, updatedAt: new Date().toISOString(), lastMessageAt: new Date().toISOString() });

async function site(browser: Browser, options: SiteOptions, viewport = PHONE, conversation: string | null = null): Promise<LanguageSite> {
  const context = await browser.newContext({ viewport, timezoneId: 'Asia/Tehran', reducedMotion: 'reduce', permissions: ['microphone'] });
  context.setDefaultTimeout(WAIT);
  const s = new LanguageSite(await context.newPage(), buildFor(options.template), options);
  await s.route(context);
  await s.startAt(conversation);
  return s;
}
const close = async (s: LanguageSite) => { await s.page.context().unrouteAll({ behavior: 'ignoreErrors' }); await s.page.context().close(); };
const panel = (page: Page) => page.locator('gs-widget .panel');
const selector = (page: Page) => page.locator('gs-widget .gs-lang-btn');
async function shot(page: Page, name: string) {
  if (process.env.SHOTS_DIR) await page.screenshot({ path: path.join(process.env.SHOTS_DIR, `${name}.png`) });
}
const settled = (page: Page) => page.waitForTimeout(250);

/**
 * Words the design itself shortens with an ellipsis: text of the visitor's or
 * the workspace's own of any length (names, previews, file names, titles),
 * never a word of a language.
 */
const OWN_TEXT = /^(Thank you|Nilufar|Article \d|About it|Sara|Orders|Delivery)$/;
/** The screen at each width of the matrix in turn, on the one page; back at the first when done. */
async function atEachWidth(page: Page, look: (width: number) => Promise<void>): Promise<void> {
  const to = async (width: number) => {
    await page.setViewportSize({ width, height: width <= 640 ? PHONE.height : 900 });
    // The layout follows the new width (the panel full screen on a phone) before anything is read.
    await expect.poll(() => page.locator('gs-widget .shell.gs-mobile-open').count()).toBe(width <= 640 ? 1 : 0);
    await settled(page);
  };
  for (const width of CHAT_WIDTHS) {
    await to(width);
    await look(width);
  }
  await to(CHAT_WIDTHS[0]);
}

for (const template of TEMPLATES) {
  test(`${template}: twenty languages at ${CHAT_WIDTHS.join(', ')} px, no word of a control cut off`, async ({ browser }) => {
    test.setTimeout(CHAT_WIDTHS.length * 240_000);
    const cut: Fault[] = [];
    const left = new Set<string>();
    await atOnce(VISITOR_LANGUAGE_IDS, async (id) => {
      const { dir, name } = visitorLanguage(id)!;
      const offered = [id, ...VISITOR_LANGUAGE_IDS.filter((x) => x !== id)];
      const look = async (s: LanguageSite, view: string, ...beside: string[]) => {
        await atEachWidth(s.page, async (width) => {
          await shot(s.page, `${template}--${id}--${view}--${width}`);
          if (view === 'languages') await expect(s.page.locator('gs-widget .gs-lang-list')).toBeVisible();
          // The panel, and what stands beside it over the page.
          for (const frame of ['.panel', ...beside]) {
            cut.push(...(await cutWords(s.page, view, ['gs-widget', frame])).filter((c) => !OWN_TEXT.test(c.text) && !DESIGNED(view, c.what))
              .map(({ text, over, what }) => ({ lang: id, where: `${view} · ${width}`, text, over, what })));
          }
        });
        for (const word of await leftoverWords(s.page, id, s.told)) left.add(word);
        expect(s.errors, `${template} ${id} ${view}`).toEqual([]);
        expect(s.foreign, `${template} ${id} ${view}`).toEqual([]);
      };

      const s = await site(browser, {
        template, offered,
        conversations: [row('c1'), row('c2', 'closed')],
        threads: { c1: demoThread(), c2: demoThread(true) },
        csat: { closed_id: 'd5', rateable: true, rating: null, operator: { name: 'Sara', avatar: null }, transcript: { available: true, to: 'a@example.com' } },
      });
      const { page } = s;
      await s.visit();
      await s.open();
      await selector(page).waitFor();
      await expect(panel(page)).toHaveAttribute('lang', id);
      expect(await panel(page).evaluate((el) => getComputedStyle(el).direction), id).toBe(dir);
      await expect(selector(page)).toHaveText(name);
      await look(s, 'home');
      // A long hint takes a second line on the narrowest phone, never smaller type.
      if (template.startsWith('t2')) expect(await page.locator('gs-widget .ph').evaluate((el) => getComputedStyle(el).fontSize), id).toBe('15px');
      await selector(page).scrollIntoViewIfNeeded();
      await selector(page).click();
      await expect(page.locator('gs-widget .gs-lang-list [role="option"]')).toHaveCount(20);
      await look(s, 'languages');
      await page.keyboard.press('Escape');
      await s.inst("i.setTab('help')");
      await page.locator('gs-widget .wy-view-kb:not(.wy-skeleton)').waitFor();
      await look(s, 'help');
      await s.inst("i.__test.openConversation('c1'); i.__test.setConnectionState('online')");
      await expect(page.locator('gs-widget [data-msg-input]')).toBeVisible();
      await look(s, 'thread');
      await s.inst("i.__test.openConversation('c2')");
      await page.locator('gs-widget [data-csat]').waitFor();
      await look(s, 'rating');
      await close(s);

      // Back in the conversation they left, as the next page opens it, with their place in the queue.
      const back = await site(browser, { template, offered, home: true, conversations: [row('c1')], threads: { c1: demoThread() } }, PHONE, 'c1');
      await back.visit();
      await back.open();
      await expect(back.page.locator('gs-widget [data-msg-input]')).toBeVisible();
      const place = template.startsWith('t1') ? wordsOf(id, 't1x').routingInQueue : word(id, 'queuePlaceWait');
      for (const said of [/12|۱۲/, ...place.split(/\{\w+\}/).map((part) => part.trim()).filter(Boolean)]) await expect(panel(back.page)).toContainText(said);
      await look(back, 'back');
      await close(back);

      // Someone new, told of an answer within minutes: the questions before a first message.
      const form = await site(browser, {
        template, offered, forms: true, config: { replyEstimate: { minutes: 10 } },
        identity: { identity_state: 'anonymous', contact: null, prechat: { ask_name: true, require_name: true, ask_email: true, require_email: true, ask_phone: true, require_phone: false, timing: 'always' } },
      });
      await form.visit();
      await form.open();
      await expect(form.page.locator('gs-widget .home-root:not(.wy-skeleton)')).toContainText(/10|۱۰/);
      await look(form, 'home-pace');
      await form.inst('i.__test.startNew()');
      await form.page.locator('gs-widget [data-prechat-submit]:visible').waitFor();
      // The workspace's own fields stand in it (docs/visitor-widget/P3A.md §5), and say what is missing.
      await form.page.locator('gs-widget [data-gs-form="prechat"] .gs-form').waitFor();
      await look(form, 'form');
      const field = (key: string) => form.page.locator(`gs-widget [data-prechat="${key}"]`);
      await field('name').fill('Sara');
      await field('email').fill('a@example.com');
      await form.page.locator('gs-widget [data-prechat-submit]').click();
      await expect(form.page.locator('gs-widget .gs-form [aria-invalid="true"]').first()).toBeFocused();
      await look(form, 'form-errors');
      await close(form);

      // A form sent into the thread.
      const asked = await site(browser, {
        template, offered, forms: true, conversations: [row('c3')],
        // Someone with a conversation has a contact: the form before a chat is behind them (routes/widgetIdentity.ts).
        identity: { identity_state: 'identified', contact: { name: null, email: null, phone: null }, prechat: { ask_name: false, ask_email: false, ask_phone: false, timing: 'after_handoff' } },
        threads: { c3: [...demoThread(), { id: 'd6', role: 'agent', sender_type: 'agent', sender_name: 'Sara', text: 'Sara', time: new Date().toISOString(), metadata: { kind: 'form_request', v: 1, form_id: DEMO_FORM } }] },
      });
      await asked.visit();
      await asked.open();
      await asked.inst("i.__test.openConversation('c3'); i.__test.setConnectionState('online')");
      await asked.page.locator('gs-widget [data-gs-form="chat"] .gs-form').waitFor();
      // Nothing is chosen yet: no file to take away.
      await expect(asked.page.locator('gs-widget .gs-form .gf-fl')).toBeHidden();
      await look(asked, 'thread-form');
      await close(asked);

      // A guided flow: six of twelve choices, every one of them, cards, and what is said when another tab had moved on.
      // Home before it, with all a workspace may put there, and an answer in about an hour.
      const guided = await site(browser, { template, offered, flows: true, home: true, config: { replyEstimate: { minutes: 60 } } });
      await guided.visit();
      await guided.open();
      await guided.page.locator('gs-widget .home-root:not(.wy-skeleton) [data-topic]').first().waitFor();
      await expect(guided.page.locator('gs-widget .wy-hc')).toHaveCount(4);
      await expect(guided.page.locator('gs-widget .home-root')).toContainText(word(id, 'homeReplyEstimateHour'));
      await look(guided, 'home-own');
      await guided.inst(`i.startFlow('${DEMO_FLOW}'); i.__test.setConnectionState('online')`);
      const choice = guided.page.locator('gs-widget [data-flow-current] [data-flow-choice]:visible');
      await expect(choice).toHaveCount(6);
      await look(guided, 'flow');
      await guided.page.locator('gs-widget .gw-more').click();
      await expect(choice).toHaveCount(12);
      await choice.first().click();
      await guided.page.locator('gs-widget .gw-card').first().waitFor();
      await choice.first().click();
      await expect(guided.page.locator('gs-widget .gs-flow [role="status"]')).toHaveText(wordsOf(id, 'flow').moved);
      await look(guided, 'flow-cards');
      await close(guided);

      // Products and a code under a message: the cards, what there is to choose, and the cart's answer.
      const shop = await site(browser, {
        template, offered, shop: true, conversations: [row('c4')],
        threads: { c4: [...demoThread(), { id: 'd7', role: 'agent', sender_type: 'agent', sender_name: 'Sara', text: 'Sara', time: new Date().toISOString(), metadata: DEMO_SHOP }] },
      });
      await shop.visit();
      await shop.open();
      await shop.inst("i.__test.openConversation('c4'); i.__test.setConnectionState('online')");
      const card = shop.page.locator('gs-widget [data-shop-product="101"]');
      await card.waitFor();
      await look(shop, 'shop');
      await card.locator('[data-shop-do="add"]').click();
      await card.locator('select').first().selectOption('black');
      await card.locator('select').nth(1).selectOption('42');
      await expect(card.locator('.gp-choose .gp-price')).toContainText('$125.00');
      await look(shop, 'shop-choice');
      await card.locator('[data-shop-do="confirm"]').click();
      await expect(card.getByRole('status')).toHaveText(wordsOf(id, 'shop').added);
      await look(shop, 'shop-added');
      await close(shop);

      // Their tickets: the way on home, one in each state, one that was closed, and the form that goes on from it, with what is missing.
      const server = Object.assign(new TicketServer({ name: 'required', phone: 'required' }), { words: wordsOf(id, 'ticket'), attachments: true });
      server.seed('t1', [['visitor', 'Hello']], { subject: 'Closed long ago', status: 'closed' });
      server.seed('t2', [['visitor', 'Hello']], { subject: 'My order has not come', status: 'resolved' });
      server.seed('t3', [['visitor', 'Hello']], { subject: 'Which size is right for me?' });
      server.seed('t4', [['visitor', 'Hello']], { subject: 'The lamp' });
      ['Sara', 'Sara'].forEach((said) => server.write('t4', 'team', said));
      const ticketed = await site(browser, { template, offered, tickets: { server, mode: 'both' } });
      const at = (what: string) => ticketed.page.locator(`gs-widget ${what}`);
      await ticketed.visit();
      await ticketed.open();
      await at('[data-ticket-way]').waitFor();
      await look(ticketed, 'ticket-home');
      await at('[data-ticket-way]').click();
      await expect(at('[data-ticket-row]')).toHaveCount(4);
      await look(ticketed, 'tickets');
      // (A subject in another direction stays on the side of the rest.)
      expect(await at('.gk-name').first().evaluate((el) => {
        const words = document.createRange();
        words.selectNodeContents(el);
        const [text, box] = [words.getBoundingClientRect(), el.getBoundingClientRect()];
        return text.left - box.left > box.right - text.right ? 'rtl' : 'ltr';
      }), id).toBe(dir);
      ['t2', 't3', 't4'].forEach((open) => server.close(open));
      // (By the keyboard: a mouse left where the row was would lie on what comes there.)
      await at('[data-ticket-row="t1"]').press('Enter');
      await at('[data-ticket-do="follow"]').waitFor();
      await look(ticketed, 'ticket-closed');
      await at('[data-ticket-do="follow"]').press('Enter');
      await at('[data-ticket-do="send"]').click();
      await expect(at('.gs-form [aria-invalid="true"]').first()).toBeFocused();
      await look(ticketed, 'ticket-form');
      await close(ticketed);

      // Whether anybody is there could not be told.
      const unknown = await site(browser, { template, offered, availability: { unknown: true } });
      await unknown.visit();
      await unknown.open();
      await expect(unknown.page.locator('gs-widget .home-root:not(.wy-skeleton)')).toContainText(word(id, 'homeReplyUnknown'));
      await look(unknown, 'home-unknown');
      await close(unknown);

      // The call center's calls in the chat (docs/visitor-widget/P7.md §7.2): nobody there; one that runs, so that another is refused; all three after one nobody answered.
      const says = wordsOf(id, 'callx');
      const calls = await site(browser, {
        template, offered, calls: { actions: true }, conversations: [row('c1')], threads: { c1: [...demoThread(), callInvitation('video')] },
      }, PHONE, 'c1');
      await calls.page.addInitScript(standInCallWidget, WS);
      await calls.visit();
      await calls.open();
      const calling = async (state: string, staffed: boolean, does: string[], line = '') => {
        await calls.page.evaluate((now) => { Object.assign((window as unknown as { CallCenterWidget: object }).CallCenterWidget, now); }, { state, staffed });
        await expect(calls.page.locator('gs-widget [data-calls-do]')).toHaveText(does.map((kind) => says[kind]));
        await expect(calls.page.locator('gs-widget [data-calls-say]')).toHaveText(line && says[line]);
      };
      await calling('offline', false, ['callback'], 'away');
      await look(calls, 'calls-away');
      await calling('in_call', true, ['resume']);
      await calls.page.locator('gs-widget [data-ci-action="join"]').click();
      await expect(calls.page.locator('gs-widget .ci-err')).toHaveText(says.oneCall);
      await look(calls, 'calls-running');
      await calling('error', true, ['voice', 'video', 'callback'], 'missed');
      await look(calls, 'calls');
      await close(calls);

      // A screen in the chat's own call (§7.3): the operator's question; the visitor's own, over the page too; over, and why not again; the operator's.
      const shared = await ChatCallPage.open(browser, buildFor(template), { template, offered, viewport: PHONE, invitation: 'video', calls: { share: true } });
      const share = (part: string) => shared.chat(`[data-share-${part}]:visible`);
      await shared.openChat();
      await shared.join();
      await expect(share('start')).toHaveText(says.share);
      await shared.room((room) => room.ask());
      await expect(share('decline')).toHaveText(says.decline);
      await look(shared.site, 'share-asked', '.gs-share-bar');
      await share('accept').click();
      await expect(share('line')).toHaveText(says.live);
      await expect(share('preview')).toHaveText(says.preview);
      await look(shared.site, 'share-own', '.gs-share-bar');
      await shared.room((room) => { room.stopNatively(); });
      await expect(share('say')).toHaveText(says.ended);
      await shared.room((room) => room.record(true));
      await expect(share('why')).toHaveText(says.call_recording);
      await look(shared.site, 'share-not');
      await shared.room((room) => { room.record(false); room.show(); });
      await expect(share('full')).toHaveText(says.full);
      await look(shared.site, 'share-theirs');
      await shared.close();

      // The team away: a message to leave.
      const closed: SiteOptions = { template, offered, config: { availability: { state: 'offline', offlineMode: 'capture_message', offline_mode: 'capture_message', liveChatEnabled: true, next_open_at: new Date(Date.now() + 15 * 3600_000).toISOString() } } };
      const away = await site(browser, closed);
      await away.visit();
      await away.open();
      await away.page.locator('gs-widget .home-root:not(.wy-skeleton)').waitFor();
      await look(away, 'away-home');
      await away.inst('i.__test.startNew()');
      await look(away, 'away');
      await close(away);

      // The same for a workspace that prefers a ticket: its form, and under it the way to that message.
      const prefers = await site(browser, { ...closed, tickets: { server: Object.assign(new TicketServer(), { words: wordsOf(id, 'ticket') }), mode: 'prefer' } });
      await prefers.visit();
      await prefers.open();
      await prefers.page.locator('gs-widget .home-root:not(.wy-skeleton)').waitFor();
      await prefers.inst('i.__test.startNew()');
      await prefers.page.locator('gs-widget [data-ticket-do="message"]').waitFor();
      await look(prefers, 'ticket-away');
      await close(prefers);

      // The same asked for before the file that draws it in the thread is there: the form.
      const early = await site(browser, closed);
      const late = early.hold('runtime-late');
      await early.visit();
      await early.open();
      await early.inst('i.__test.startNew()');
      await early.page.locator('gs-widget [data-fb="message"]').waitFor();
      await look(early, 'away-form');
      late.release();
      await close(early);
    });
    recordFit(template, cut);
    expect(cut.map(faultLine)).toEqual([]);
    expect([...left]).toEqual([]);
  });
}

/**
 * What scrolls inside the open panel with round corners of its own: one
 * Chromium build (headless-shell 159) then left the panel's own corners
 * black in a picture of the page. No other build tried showed it, so the
 * pixels alone prove nothing where this spec runs; the boxes do.
 */
const roundScrollers = (page: Page) => panel(page).evaluate((root) => [...root.querySelectorAll<HTMLElement>('*')].filter((el) => {
  const style = getComputedStyle(el);
  return el.scrollHeight > el.clientHeight + 1 && /auto|scroll/.test(style.overflowY) && parseFloat(style.borderTopLeftRadius) > 0;
}).map((el) => `${el.tagName.toLowerCase()}.${el.className}`));
/** The page behind each corner of the panel, out of a picture of the whole page (a small clip was painted right with the fault there). */
async function corners(page: Page): Promise<number[][]> {
  const box = (await panel(page).boundingBox())!;
  const picture = (await page.screenshot()).toString('base64');
  return page.evaluate(async ({ png, x, y, width, height }) => {
    const image = new Image();
    image.src = `data:image/png;base64,${png}`;
    await image.decode();
    const canvas = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height }).getContext('2d')!;
    canvas.drawImage(image, 0, 0);
    return [[x + 2, y + 2], [x + width - 3, y + 2], [x + 2, y + height - 3], [x + width - 3, y + height - 3]]
      .map(([left, top]) => [...canvas.getImageData(Math.round(left), Math.round(top), 1, 1).data.slice(0, 3)]);
  }, { png: picture, ...box });
}

for (const template of ['t1', 't2']) {
  test(`${template}: on a desktop the open list leaves the panel's round corners alone`, async ({ browser }) => {
    const s = await site(browser, { template, offered: [...VISITOR_LANGUAGE_IDS] }, { width: 1440, height: 900 });
    const { page } = s;
    await s.visit();
    await s.open();
    await selector(page).click();
    const list = page.locator('gs-widget .gs-lang-list');
    await expect(list).toBeVisible();
    await settled(page);
    expect(await list.evaluate((el) => el.scrollHeight > el.clientHeight + 1), 'the list of twenty scrolls').toBe(true);
    expect(await roundScrollers(page)).toEqual([]);
    for (const pixel of await corners(page)) expect(Math.min(...pixel), `the page behind the corner: ${pixel}`).toBeGreaterThan(150);
    // The guard can fail: the scroller put back on the round box, as it once was.
    await list.evaluate((el) => {
      const style = document.createElement('style');
      style.textContent = '.gs-lang-frame { overflow-y: auto; max-block-size: 240px; } .gs-lang-list { overflow: visible; max-block-size: none; }';
      (el.getRootNode() as ShadowRoot).appendChild(style);
    });
    expect(await roundScrollers(page)).toEqual([expect.stringContaining('gs-lang-frame')]);
    await close(s);
  });
}

const textOf = (page: Page) => panel(page).evaluate((el) => (el as HTMLElement).innerText);
/** Opens home's list and picks `id`; done when the panel speaks it. */
async function pick(page: Page, id: string, spoken = true) {
  await selector(page).click();
  await page.locator(`gs-widget .gs-lang-list [data-lang="${id}"]`).click();
  if (spoken) await expect(panel(page)).toHaveAttribute('lang', id);
}
const languageFiles = (s: LanguageSite) => s.files().filter((f) => /^runtime(-i18n)?(-(?!call|chat|kb|late|ext|lang|rt|home|queue|part)[a-z-]+)?\.js$/.test(f));

test('a first paint in German: its one file, and no other language', async ({ browser }) => {
  const s = await site(browser, { template: 'default', offered: ['de', 'en', 'fa'] });
  await s.visit();
  await s.open();
  await selector(s.page).waitFor();
  expect(languageFiles(s)).toEqual(['runtime-de.js']);
  expect(await textOf(s.page)).toContain(wordsOf('de', 'server').welcome);
  await close(s);
});

for (const [id, iransans] of [['fa', true], ['ar', false], ['ur', false], ['he', false]] as const) {
  test(`${id} reads in ${iransans ? 'IRANSans' : 'the system\'s own face, never IRANSans'}`, async ({ browser }) => {
    const s = await site(browser, { template: 't1', offered: [id] });
    await s.visit();
    await s.open();
    await s.page.locator('gs-widget .home-root:not(.wy-skeleton)').waitFor();
    await settled(s.page);
    expect(s.files().some((f) => /iransans/i.test(f))).toBe(iransans);
    const stack = await s.page.locator('gs-widget .home-root').evaluate((el) => getComputedStyle(el).fontFamily);
    expect(/IRANSans/i.test(stack)).toBe(iransans);
    await close(s);
  });
}

for (const template of ['default', 't1', 't2']) {
  test(`${template}: the choice is spoken at once, and on the visitor's next page`, async ({ browser }) => {
    const s = await site(browser, { template, offered: ['en', 'fa', 'de'] });
    const { page } = s;
    await s.visit();
    await s.open();
    await selector(page).waitFor();
    await pick(page, 'de');
    expect(await textOf(page)).not.toContain(word('en', 'home') === word('de', 'home') ? '\u0000' : wordsOf('en', 'server').welcome);
    await expect(selector(page)).toHaveText('Deutsch');
    await expect(selector(page)).toBeFocused();
    await pick(page, 'fa');
    expect(await panel(page).evaluate((el) => getComputedStyle(el).direction)).toBe('rtl');
    // One request for each language's words, the one spoken first included.
    expect(languageFiles(s)).toEqual(['runtime-en.js', 'runtime-i18n-de.js', 'runtime-i18n-fa.js']);

    s.requests.length = 0;
    await s.visit();
    await s.open();
    await expect(panel(page)).toHaveAttribute('lang', 'fa');
    expect(s.boots.at(-1)).toMatchObject({ ui_language: 'fa' });
    expect(languageFiles(s)).toEqual(['runtime-fa.js']);
    expect(s.errors).toEqual([]);
    await close(s);
  });
}

/** The thread's own page, connected, and its composer. */
async function inThread(browser: Browser) {
  const s = await site(browser, { template: 't1', offered: ['en', 'fa', 'de'], conversations: [row('c1')], threads: { c1: demoThread() } }, PHONE, 'c1');
  await s.visit();
  await s.open();
  const input = s.page.locator('gs-widget [data-msg-input]');
  await expect(input).toBeVisible();
  await s.inst("i.__test.setConnectionState('online')");
  return { s, page: s.page, input };
}

test('in a conversation: the draft and a message on its way stay the same ones', async ({ browser }) => {
  const { s, page, input } = await inThread(browser);
  const message = s.hold('/api/widget/message');
  await input.fill('On its way');
  await input.press('Enter');
  const bubble = page.locator('gs-widget .msg-row').getByText('On its way');
  await expect(bubble).toHaveCount(1);
  await expect.poll(() => message.waiting).toBe(1);
  await input.fill('And one more thing');
  for (const id of ['fa', 'de', 'en', 'de']) {
    await s.inst(`i.__test.language.pick('${id}')`);
    await expect(panel(page)).toHaveAttribute('lang', id);
    await expect(input).toHaveValue('And one more thing');
    await expect(bubble).toHaveCount(1);
  }
  await shot(page, 'thread-switched');
  message.release();
  await expect.poll(() => s.messages.length).toBe(1);
  await settled(page);
  expect(s.messages).toHaveLength(1);
  expect(s.messages[0]).toMatchObject({ conversation_id: 'c1', client_message_id: expect.any(String) });
  await expect(bubble).toHaveCount(1);
  await expect(input).toHaveValue('And one more thing');
  expect(await textOf(page)).toContain('Gestern');
  expect(s.errors).toEqual([]);
  await close(s);
});

test('in a conversation: a file being sent goes on, once', async ({ browser }) => {
  const { s, page, input } = await inThread(browser);
  const upload = s.hold('/attachments/init');
  await page.locator('gs-widget [data-attach-input]').setInputFiles({ name: 'receipt.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgo=', 'base64') });
  await input.fill('With the receipt');
  await expect.poll(() => upload.waiting).toBe(1);
  for (const id of ['fa', 'de']) {
    await s.inst(`i.__test.language.pick('${id}')`);
    await expect(panel(page)).toHaveAttribute('lang', id);
  }
  await shot(page, 'upload-switched');
  upload.release();
  await expect.poll(() => s.requests.filter((u) => u.endsWith('/upload')).length).toBe(1);
  await settled(page);
  expect(s.requests.filter((u) => u.includes('/attachments/init'))).toHaveLength(1);
  // And it is the one sent, with the words beside it.
  await expect(input).toHaveValue('With the receipt');
  await input.press('Enter');
  await expect.poll(() => s.messages.length).toBe(1);
  expect(JSON.stringify(s.messages[0])).toContain('att-1');
  expect(JSON.stringify(s.messages[0])).toContain('With the receipt');
  expect(s.errors).toEqual([]);
  await close(s);
});

for (const template of ['default', 't1', 't2']) {
  test(`${template}: in a conversation, the quote, the place it is read to and the unread count stay`, async ({ browser }) => {
    const earlier = Array.from({ length: 30 }, (_, i) => ({
      id: `e${i}`, role: i % 2 ? 'agent' : 'visitor', sender_type: i % 2 ? 'agent' : 'contact', ...(i % 2 ? { sender_name: 'Sara' } : {}),
      text: `Earlier line ${i}`, time: new Date(Date.now() - (3000 - i) * 60_000).toISOString(),
    }));
    const s = await site(browser, { template, offered: ['en', 'fa', 'de'], conversations: [row('c1'), row('c2')], threads: { c1: [...earlier, ...demoThread()] } }, PHONE, 'c1');
    const { page } = s;
    await s.visit();
    await s.open();
    const input = page.locator('gs-widget [data-msg-input]');
    await expect(input).toBeVisible();
    await s.inst("i.__test.setConnectionState('online')");
    // Their own line quoted, then the thread read further up.
    await page.locator('gs-widget [data-msg-reply-text="Thank you"]').first().evaluate((el) => (el as HTMLElement).click());
    const quote = page.locator('gs-widget [data-reply-preview]');
    await expect(quote).toContainText('Thank you');
    await expect(quote).toContainText(word('en', 'you'));
    const line = page.locator('gs-widget .msg-row').getByText('Earlier line 14', { exact: true });
    await expect(async () => {
      await line.hover({ force: true });
      await settled(page);
      await expect(line).toBeInViewport({ timeout: 100 });
    }).toPass();
    await page.evaluate(() => { (window as unknown as { __line?: Element }).__line = document.querySelector('gs-widget')!.shadowRoot!.querySelector('[data-chat-messages]')!; });
    // (The other conversation has two unseen answers.)
    const unread = page.locator('gs-widget .launcher .badge');
    await expect(unread).toHaveText('2');
    for (const id of ['fa', 'de', 'en', 'fa']) {
      await s.inst(`i.__test.language.pick('${id}')`);
      await expect(panel(page)).toHaveAttribute('lang', id);
      await expect(quote).toContainText('Thank you');
      await expect(quote).toContainText(word(id, 'you'));
      await expect(line).toBeInViewport();
      // The same count, in the digits of the language spoken now.
      await expect(unread).toHaveText(id === 'fa' ? '۲' : '2');
    }
    // The list itself was never replaced: nothing of the visitor's was read again.
    expect(await page.evaluate(() => (window as unknown as { __line?: Element }).__line!.isConnected)).toBe(true);
    await shot(page, `${template}-quote-switched`);
    await input.fill('About this');
    await input.press('Enter');
    await expect.poll(() => s.messages.length).toBe(1);
    expect(s.messages[0]).toMatchObject({ conversation_id: 'c1' });
    expect(JSON.stringify(s.messages[0])).toContain('Thank you');
    expect(s.errors).toEqual([]);
    await close(s);
  });
}

test('in a call: it goes on, in the new language, on the same surface', async ({ browser }) => {
  const { s, page } = await inThread(browser);
  await s.inst("i.__test.callSurface({ phase: 'connected', channel: 'audio', connectedAt: Date.now() - 65000, micEnabled: true })");
  const surface = page.locator('gs-widget [data-call-surface]');
  await expect(surface).toBeVisible();
  await surface.evaluate((el) => { (window as unknown as { __call?: Element }).__call = el; });
  const label = () => surface.locator('[data-call-action]').first().evaluate((el) => `${el.getAttribute('aria-label') ?? ''} ${el.textContent ?? ''}`);
  const before = await label();
  for (const id of ['de', 'fa']) {
    await s.inst(`i.__test.language.pick('${id}')`);
    await expect(panel(page)).toHaveAttribute('lang', id);
    await expect(surface).toHaveAttribute('data-phase', 'connected');
    expect(await page.evaluate(() => (window as unknown as { __call?: Element }).__call!.isConnected)).toBe(true);
    expect(await label()).not.toBe(before);
  }
  await shot(page, 'call-switched');
  expect(s.errors).toEqual([]);
  await close(s);
});

test('two quick picks: the last one is spoken, whichever answers first', async ({ browser }) => {
  const s = await site(browser, { template: 'default', offered: ['en', 'fa', 'de'] });
  const { page } = s;
  await s.visit();
  await s.open();
  await selector(page).waitFor();
  const slow = s.hold('ui_language=fa');
  await s.inst("i.__test.language.pick('fa')");
  await expect.poll(() => slow.waiting).toBe(1);
  await s.inst("i.__test.language.pick('de')");
  await expect(panel(page)).toHaveAttribute('lang', 'de');
  slow.release();
  await page.waitForTimeout(500);
  await expect(panel(page)).toHaveAttribute('lang', 'de');
  await close(s);
});

for (const [name, part, how] of [['the config', '/api/widget/config', 503], ['the language\'s file', '/runtime-i18n-', 'network']] as const) {
  test(`${name} does not come: the widget keeps its language, says so, and the next try works`, async ({ browser }) => {
    const s = await site(browser, { template: 'default', offered: ['en', 'fa', 'de'] });
    const { page } = s;
    await s.visit();
    await s.open();
    await selector(page).waitFor();
    s.failing.set(part, how);
    await pick(page, 'de', false);
    await expect(page.locator('gs-widget .gs-lang-note')).toHaveText(word('en', 'langFailed'));
    await expect(panel(page)).toHaveAttribute('lang', 'en');
    expect(await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('gs:lang:')))).toEqual([]);
    s.failing.clear();
    await pick(page, 'de');
    await expect(page.locator('gs-widget .gs-lang-note')).toBeHidden();
    await close(s);
  });
}

test('a browser that refuses storage: the choice works for this page', async ({ browser }) => {
  const s = await site(browser, { template: 'default', offered: ['en', 'fa', 'de'] });
  await s.page.addInitScript(() => {
    const refuse = () => { throw new DOMException('refused', 'SecurityError'); };
    Object.defineProperty(window, 'localStorage', { configurable: true, get: refuse });
    Object.defineProperty(window, 'sessionStorage', { configurable: true, get: refuse });
  });
  await s.visit();
  await s.open();
  await selector(s.page).waitFor();
  await pick(s.page, 'fa');
  expect(s.errors).toEqual([]);
  await close(s);
});

for (const [name, options] of [
  ['no list set up', { offered: [] }],
  ['the language fixed by the workspace', { offered: ['fa', 'en', 'de'], fixed: true }],
  ['a list of one', { offered: ['fa'] }],
] as const) {
  test(`${name}: no selector, and nothing asked for it`, async ({ browser }) => {
    const s = await site(browser, { template: 'default', offered: [...options.offered], fixed: 'fixed' in options });
    await s.visit();
    await s.open();
    await s.page.locator('gs-widget .home-root:not(.wy-skeleton)').waitFor();
    await settled(s.page);
    await expect(selector(s.page)).toHaveCount(0);
    expect(s.files().filter((f) => /runtime-lang|runtime-i18n/.test(f))).toEqual([]);
    expect(s.boots[0]).not.toHaveProperty('ui_language');
    expect(await s.page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('gs:lang:')))).toEqual([]);
    await close(s);
  });
}

for (const template of TEMPLATES) {
  test(`${template}: on a home with nothing else on it, every language can still be reached`, async ({ browser }) => {
    const s = await site(browser, { template, offered: [...VISITOR_LANGUAGE_IDS], config: { features: { chat: true, knowledgeBase: false } } });
    await s.visit();
    await s.open();
    await selector(s.page).waitFor();
    // A real pointer: a row under the header would not take it.
    await pick(s.page, 'fa');
    await pick(s.page, 'ur');
    await shot(s.page, `${template}-short-home`);
    await selector(s.page).click();
    await shot(s.page, `${template}-short-home-list`);
    await close(s);
  });
}
