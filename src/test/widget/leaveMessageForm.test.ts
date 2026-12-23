/**
 * The leave-a-message form (nobody there in `default`, or a full monthly
 * chat quota in every template), once it is sent, with the SHIPPED
 * runtime.js, runtime-late.js and the real renderers
 * (coreFeaturesHarness.ts):
 *
 *  - the thread on screen is the conversation the message opened: its
 *    channel is joined, polling asks for it, and the team's answer appears
 *    under the message, as the form promises;
 *  - a visitor who went on to read another conversation meanwhile keeps it,
 *    and so does one whose team wrote first in one of its own;
 *  - the department picked before writing goes with the message, from the
 *    form and from the away thread (t1, t2).
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { boot, click, flush, key, resetWindow, typeInto, type ApiAnswer, type BootOptions, type Harness } from './coreFeaturesHarness';

beforeEach(() => { vi.useRealTimers(); resetWindow(); });
afterEach(() => { vi.restoreAllMocks(); });

const RENDERERS = ['default', 't1', 't2'] as const;
const CID = 'c-left';
const AWAY = { state: 'offline', offline_mode: 'capture_message', next_open_at: null };
const QUOTA = { state: 'online', quota_full: true };
const LEFT: ApiAnswer = { body: { ok: true, captured: true, conversation_id: CID, transitioning: false } };
const isLeave = (u: string) => u.endsWith('/api/widget/offline-messages');
const leaves = (h: Harness) => h.posts.filter((p) => isLeave(p.url));
const thread = (h: Harness) => h.q('[data-chat-messages]')?.textContent || '';
const reply = (id: string, text: string) => ({
  id, conversation_id: CID, role: 'agent', sender_type: 'agent', sender_name: 'سارا', text, time: new Date().toISOString(),
});
const own = (id: string, text: string) => ({
  id, conversation_id: CID, role: 'visitor', sender_type: 'contact', text, time: new Date().toISOString(),
});

function start(renderer: (typeof RENDERERS)[number], opts: BootOptions & { leave?: () => ApiAnswer | Promise<ApiAnswer>; availability?: Record<string, unknown>; departments?: unknown } = {}) {
  return boot({
    ...opts,
    renderer,
    config: { availability: opts.availability || (renderer === 'default' ? AWAY : QUOTA) },
    api: (u) => {
      if (isLeave(u)) return (opts.leave || (() => LEFT))();
      if (u.includes('/api/widget/departments/visible')) return { body: opts.departments || { mode: 'general', visible_departments: [] } };
      return undefined;
    },
  });
}
async function toChat(h: Harness) {
  await flush(30);
  h.runtime.setTab('chat');
  await flush(30);
}
async function leave(h: Harness, text: string) {
  typeInto(h.q<HTMLInputElement>('[data-fb="email"]')!, 'sara@example.com');
  typeInto(h.q<HTMLTextAreaElement>('[data-fb="message"]')!, text);
  click(h.q('[data-fb-submit]'));
  await flush(20);
}

describe('the message left is the thread on screen', () => {
  for (const renderer of RENDERERS) {
    it(`${renderer}: its channel is joined and the team's answer appears (realtime)`, async () => {
      const h = start(renderer, { realtime: true });
      await toChat(h);
      await leave(h, 'قیمت پنل چند است؟');
      expect(leaves(h)).toHaveLength(1);
      expect(h.subscriptions).toContain('+' + CID);
      h.emitMessages([own('m-1', 'قیمت پنل چند است؟')]);
      h.emitMessages([reply('m-2', 'سلام، همین الان می‌فرستم')]);
      await flush(20);
      expect(thread(h)).toContain('سلام، همین الان می‌فرستم');
      // The message's own row is the bubble already there, never a second one.
      expect(thread(h).split('قیمت پنل چند است؟')).toHaveLength(2);
    });

    it(`${renderer}: polling asks for it and the team's answer appears`, async () => {
      const h = start(renderer);
      await toChat(h);
      await leave(h, 'قیمت پنل چند است؟');
      expect(h.pollConversationId()).toBe(CID);
      h.emitPoll([own('m-1', 'قیمت پنل چند است؟'), reply('m-2', 'سلام، همین الان می‌فرستم')]);
      await flush(20);
      expect(thread(h)).toContain('سلام، همین الان می‌فرستم');
      expect(thread(h).split('قیمت پنل چند است؟')).toHaveLength(2);
    });
  }

  it('the next message goes into it, not into a second conversation', async () => {
    const h = start('default');
    await toChat(h);
    await leave(h, 'قیمت پنل چند است؟');
    h.runtime.__test.setConnectionState('online');
    h.runtime.__test.send('یک سوال دیگر هم دارم');
    await flush(10);
    const sent = h.posts.filter((p) => p.url === 'chat:sendMessage');
    expect(sent).toHaveLength(1);
    expect(sent[0].body).toMatchObject({ conversationId: CID, forceNewConversation: false });
  });

  it('a visitor reading another conversation when the answer comes keeps it', async () => {
    let release: (a: ApiAnswer) => void = () => {};
    const h = start('default', {
      leave: () => new Promise<ApiAnswer>((r) => { release = r; }),
      conversations: [{ id: 'c-old', status: 'closed', hasVisitorMessage: true, endedAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' }],
      history: { 'c-old': [{ id: 'o-1', role: 'visitor', sender_type: 'contact', text: 'سوال قدیمی', time: '2026-01-01T00:00:00Z' }] },
      realtime: true,
    });
    await toChat(h);
    await leave(h, 'قیمت پنل چند است؟');
    h.runtime.__test.openConversation('c-old');
    await flush(20);
    expect(thread(h)).toContain('سوال قدیمی');
    release(LEFT);
    await flush(20);
    expect(h.runtime.__test.chatState().conversationId).toBe('c-old');
    expect(thread(h)).toContain('سوال قدیمی');
    expect(thread(h)).not.toContain('قیمت پنل چند است؟');
  });

  it('a conversation the team opened meanwhile keeps the screen', async () => {
    let release: (a: ApiAnswer) => void = () => {};
    const h = start('t1', {
      leave: () => new Promise<ApiAnswer>((r) => { release = r; }),
      history: { 'c-team': [{ id: 't-1', role: 'agent', sender_type: 'agent', text: 'سلام، کمکی لازم دارید؟', time: new Date().toISOString() }] },
    });
    await toChat(h);
    await leave(h, 'قیمت پنل چند است؟');
    h.emitPollConversation('c-team', 'open');
    await flush(20);
    expect(h.runtime.__test.chatState().conversationId).toBe('c-team');
    release(LEFT);
    await flush(20);
    expect(h.runtime.__test.chatState().conversationId).toBe('c-team');
    expect(h.runtime.__test.chatState().messages).toHaveLength(1);
  });
});

describe('the department picked goes with the message left', () => {
  const SALES = 'aaaaaaaa-0000-4000-8000-000000000001';
  const SUPPORT = 'aaaaaaaa-0000-4000-8000-000000000002';
  const caps = { chat: true, audio: false, video: false };
  const MULTI = {
    mode: 'multi', channel: 'chat', default_department_id: null,
    visible_departments: [{ id: SALES, name: 'فروش', capabilities: caps, online: false }, { id: SUPPORT, name: 'پشتیبانی', capabilities: caps, online: false }],
  };

  for (const renderer of RENDERERS) {
    it(`${renderer}: from the form`, async () => {
      const h = start(renderer, { departments: MULTI });
      await toChat(h);
      click(h.q(`[data-dept-id="${SUPPORT}"]`));
      await flush(20);
      await leave(h, 'سفارشم نرسیده');
      expect(leaves(h)).toHaveLength(1);
      expect(leaves(h)[0].body).toMatchObject({ message: 'سفارشم نرسیده', department_id: SUPPORT });
    });
  }

  for (const renderer of ['t1', 't2'] as const) {
    it(`${renderer}: from the thread, away`, async () => {
      for (const f of [`presentation-${renderer}-x.js`, 'runtime-late.js']) {
        new Function(readFileSync(resolve(process.cwd(), 'public/widget', f), 'utf8')).call(window);
      }
      const h = start(renderer, { departments: MULTI, availability: AWAY });
      await toChat(h);
      h.runtime.__test.setConnectionState('online');
      click(h.q(`[data-dept-id="${SUPPORT}"]`));
      await flush(20);
      const composer = h.q<HTMLTextAreaElement>('[data-msg-input]')!;
      typeInto(composer, 'سفارشم نرسیده');
      key(composer, 'Enter');
      await flush(20);
      expect(leaves(h)).toHaveLength(1);
      expect(leaves(h)[0].body).toMatchObject({ message: 'سفارشم نرسیده', department_id: SUPPORT });
      expect(typeof leaves(h)[0].body.client_message_id).toBe('string');
    });
  }

  it('without departments the request names none', async () => {
    const h = start('default');
    await toChat(h);
    await leave(h, 'سلام');
    expect(leaves(h)[0].body).not.toHaveProperty('department_id');
  });
});
