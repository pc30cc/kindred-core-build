/**
 * Reading a thread's history (public/widget/runtime-chat.js): a request that
 * failed is not an empty conversation. Its answer says `failed`, so the
 * runtime can ask again instead of painting (and marking read) a thread it
 * never got. A thread the server refuses is empty, as it always was: asking
 * again would not change it.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { JSDOM } from 'jsdom';

const SRC = readFileSync(resolve(process.cwd(), 'public/widget/runtime-chat.js'), 'utf8');
const doms: JSDOM[] = [];
afterEach(() => { while (doms.length) doms.pop()!.window.close(); });

type Result = { conversationId: string | null; messages: unknown[]; failed?: boolean };
type Load = (o: Record<string, unknown>) => void;

function chatModule() {
  const dom = new JSDOM('<!doctype html><body></body>', { url: 'https://customer.example/', runScripts: 'outside-only' });
  doms.push(dom);
  const w = dom.window as unknown as { eval(s: string): void; __gs_mod_chat: { loadHistory: Load; loadConversationHistory: Load } };
  w.eval(SRC);
  return w.__gs_mod_chat;
}
const answer = (status: number, body: unknown) => () => Promise.resolve({ ok: status < 300, status, json: () => Promise.resolve(body) });
const read = (load: Load, fetchWith: () => Promise<unknown>) => new Promise<Result>((onResult) => {
  load({ apiBase: 'https://api.test', workspaceId: 'ws', conversationId: 'c1', fetchWith, onResult });
});
const MESSAGES = [{ id: 'm1', role: 'operator', text: 'hi' }];

describe('a history that could not be read says so', () => {
  it('the named conversation', async () => {
    const { loadConversationHistory: load } = chatModule();
    expect(await read(load, answer(503, { error: 'unavailable' }))).toEqual({ conversationId: 'c1', messages: [], failed: true });
    expect((await read(load, answer(429, { error: 'rate_limited' }))).failed).toBe(true);
    expect(await read(load, () => Promise.reject(new TypeError('Failed to fetch')))).toEqual({ conversationId: 'c1', messages: [], failed: true });
    expect(await read(load, answer(404, { error: 'not_found' }))).toEqual({ conversationId: 'c1', messages: [], failed: false });
    const ok = await read(load, answer(200, { messages: MESSAGES }));
    expect(ok).toMatchObject({ conversationId: 'c1', messages: MESSAGES });
    expect(ok.failed).toBeFalsy();
    // A thread with no message yet is an answer, not a failure.
    expect((await read(load, answer(200, { messages: [] }))).failed).toBeFalsy();
  });

  it('the visitor\'s latest conversation', async () => {
    const { loadHistory: load } = chatModule();
    expect(await read(load, answer(500, { error: 'internal' }))).toEqual({ conversationId: null, messages: [], failed: true });
    expect(await read(load, () => Promise.reject(new TypeError('Failed to fetch')))).toEqual({ conversationId: null, messages: [], failed: true });
    const ok = await read(load, answer(200, { conversation_id: 'c9', messages: MESSAGES }));
    expect(ok).toMatchObject({ conversationId: 'c9', messages: MESSAGES });
    expect(ok.failed).toBeFalsy();
  });
});
