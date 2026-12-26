/**
 * "Book a time" as visitors use it (docs/visitor-widget/P2C.md §4), with the
 * SHIPPED runtime.js, runtime-ext.js, runtime-late.js and the real renderers
 * (coreFeaturesHarness.ts): with a booking link the topic opens it; without
 * one it starts a real conversation under its own words, with the department
 * it names when that is one the visitor could have chosen, and a conversation
 * already begun is never moved. The topics are given as /config gives them
 * (the server's own rule, visitorTopics).
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { boot, click, flush, resetWindow, typeInto, type BootOptions, type Harness } from './coreFeaturesHarness';
import { visitorTopics, type ChatTemplateTopic } from '../../../shared/chatTemplateCatalog';

beforeEach(() => { vi.useRealTimers(); resetWindow(); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const SALES = '5b0c1f7e-6f0f-4c5a-9b57-0a4d4c1f2a10';
const SUPPORT = '0d6c2f8e-1111-4c5a-9b57-0a4d4c1f2a11';
const GONE = '99999999-1111-4c5a-9b57-0a4d4c1f2a12';
const STORED: ChatTemplateTopic[] = [
  { label: 'Book a demo', icon: 'clock', kind: 'link', booking: true, departmentId: SALES, fallback: 'I would like a demo' },
  { label: 'Track my order', icon: 'truck' },
];
const given = (booking: string | null, stored = STORED) => visitorTopics(stored, { aiAnswers: false, locale: 'en', booking });
const ONLINE = { state: 'online', offline_mode: 'capture_message', live_chat_enabled: true };
const RENDERERS = ['default', 't1', 't2'] as const;

const listed = (ids = [SALES, SUPPORT]) => ({ mode: ids.length > 1 ? 'multi' : 'single', default_department_id: ids.length > 1 ? null : ids[0], visible_departments: ids.map((id) => ({ id, name: id.slice(0, 4), online: true })) });
async function start(renderer: BootOptions['renderer'], topics = given(null), opts: BootOptions = {}, departments: (() => ReturnType<NonNullable<BootOptions['api']>>) | null = () => ({ body: listed() })): Promise<Harness> {
  const h = boot({
    renderer, ...opts,
    config: { locale: 'en', widgetLanguage: 'en', availability: ONLINE, templateOptions: { topics, ...(renderer === 't1' ? { homeTopics: true } : {}) }, ...opts.config },
    api: (u, init) => opts.api?.(u, init) ?? (u.includes('/api/widget/departments/visible') && departments ? departments() : undefined),
  });
  await flush(20);
  await new Promise((r) => setTimeout(r, 340));
  await flush(20);
  h.runtime.__test.setConnectionState('online');
  return h;
}
const chip = (h: Harness, label: string) => Array.from(h.body.querySelectorAll<HTMLElement>('[data-topic]')).find((c) => c.getAttribute('data-topic') === label)!;
const press = async (h: Harness, label: string) => { click(chip(h, label)); await flush(20); };
const sent = (h: Harness) => h.posts.filter((p) => p.url === 'chat:sendMessage').map((p) => [p.body.text, p.body.departmentId ?? null]);
const picked = () => (window as unknown as { __gs_departments: { getSelectedId: () => string | null; select: (id: string) => void } }).__gs_departments;

describe.each(RENDERERS)('%s', (renderer) => {
  it('with a booking link the page opens in a new tab, and nothing is sent or chosen', async () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);
    const h = await start(renderer, given('https://book.example.com/demo'));
    await press(h, 'Book a demo');
    expect(open.mock.calls).toEqual([['https://book.example.com/demo', '_blank', 'noopener,noreferrer']]);
    expect(sent(h)).toEqual([]);
    expect(picked().getSelectedId()).toBeNull();
  });

  it('without one it is a real conversation: its words, once, with the department it names', async () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);
    const h = await start(renderer);
    expect(chip(h, 'Book a demo')).toBeUndefined();
    await press(h, 'I would like a demo');
    expect(open).not.toHaveBeenCalled();
    expect(h.panel.getAttribute('data-view')).toBe('chat');
    expect(sent(h)).toEqual([['I would like a demo', SALES]]);
  });

  it('a department visitors cannot choose is left out; the words still arrive', async () => {
    const h = await start(renderer, given(null, [{ ...STORED[0], departmentId: GONE }]));
    await press(h, 'I would like a demo');
    expect(sent(h)).toEqual([['I would like a demo', null]]);
  });
});

it('a list of departments not read, or that failed: the id goes, and the server checks it', async () => {
  for (const answer of [() => new Promise<never>(() => {}), () => ({ status: 500, body: {} })]) {
    resetWindow();
    vi.restoreAllMocks();
    const h = await start('default', given(null), {}, answer);
    await press(h, 'I would like a demo');
    expect(sent(h)).toEqual([['I would like a demo', SALES]]);
  }
});

it('a conversation already begun stays with whom it is', async () => {
  const h = await start('t1', given(null), {
    conversations: [{ id: 'c1', hasVisitorMessage: true }],
    history: { c1: [{ id: 'm1', role: 'visitor', sender_type: 'visitor', text: 'hi', time: new Date().toISOString() }] },
  });
  h.runtime.setTab('home');
  await flush(20);
  await press(h, 'I would like a demo');
  expect(sent(h)).toEqual([['I would like a demo', null]]);
  expect(picked().getSelectedId()).toBeNull();
});

it('a pre-chat form in the way keeps the words and the department; another topic does not inherit it', async () => {
  const h = await start('default', given(null), {
    identity: { identity_state: 'anonymous', contact: null, prechat: { ask_name: true, require_name: true, timing: 'always' } },
  });
  await press(h, 'I would like a demo');
  expect(sent(h)).toEqual([]);
  expect(Object.values(h.runtime.__test.chatState().drafts)).toEqual(['I would like a demo']);
  expect(picked().getSelectedId()).toBe(SALES);
  h.runtime.setTab('home');
  await flush(20);
  await press(h, 'Track my order');
  expect(picked().getSelectedId()).toBeNull();
});

it('in a thread the visitor chose a department for, a topic that names none leaves their choice, and one that names another goes there', async () => {
  for (const [label, department] of [['Track my order', SUPPORT], ['I would like a demo', SALES]]) {
    resetWindow();
    vi.restoreAllMocks();
    const h = await start('default');
    h.runtime.setTab('chat');
    await flush(20);
    click(h.q(`[data-dept-id="${SUPPORT}"]`));
    await flush(20);
    await press(h, label);
    expect(sent(h)).toEqual([[label, department]]);
  }
});

it.each(RENDERERS)('%s: greeted by the AI and nothing written yet, the booking topic still goes to its department', async (renderer) => {
  const h = await start(renderer, given(null), {
    config: { aiAgent: { visitorFacing: true, providerReady: true, introCapable: true, introEnabled: true, suppressGreeting: true } },
    api: (u) => (u.includes('/ai-agent/intro') ? { body: { sent: true, preview: true, body: 'Hello from the AI', conversationId: null, messageId: null } } : undefined),
  });
  h.runtime.setTab('chat');
  await flush(20);
  click(h.q(`[data-dept-id="${SUPPORT}"]`));
  await flush(40);
  const greeting = () => (h.runtime.__test.chatState().messages as Array<{ introLocal?: boolean }>).map((m) => m.introLocal);
  expect(greeting()).toEqual([true]);
  expect(picked().getSelectedId()).toBe(SUPPORT);
  h.runtime.setTab('home');
  await flush(20);
  await press(h, 'I would like a demo');
  expect(sent(h)).toEqual([['I would like a demo', SALES]]);
});

it('the team away: the leave-a-message form holds the words, and its message carries the department', async () => {
  const h = await start('default', given(null), { config: { availability: { ...ONLINE, state: 'offline' } } });
  await press(h, 'I would like a demo');
  expect(h.q<HTMLTextAreaElement>('[data-fb="message"]')!.value).toBe('I would like a demo');
  typeInto(h.q<HTMLInputElement>('[data-fb="email"]')! as unknown as HTMLTextAreaElement, 'a@example.com');
  const name = h.q<HTMLInputElement>('[data-fb="name"]');
  if (name) typeInto(name as unknown as HTMLTextAreaElement, 'Sam');
  click(h.q('[data-fb-submit]') ?? h.body.querySelector('button[type="submit"], .fallback-submit, .prechat-submit'));
  await flush(20);
  const kept = h.posts.filter((p) => p.url.includes('/api/widget/offline-messages'));
  expect(kept.map((p) => [p.body.message, p.body.department_id])).toEqual([['I would like a demo', SALES]]);
});
