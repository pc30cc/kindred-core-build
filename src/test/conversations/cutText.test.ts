// @vitest-environment node
/**
 * Text is cut between characters, never inside one (shared/cutText.ts), and
 * the places that cut a customer's text for storage or for a push use it: a
 * subject, a chunk of the knowledge base, a mail's snippet, a push line, the
 * label of a bot's button. A document of ours holds no half character even
 * when a string in it does (shared/wholeJson.ts).
 */
import { simpleParser } from 'mailparser';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { toYahooParsedMessage } from '../../../channels/mail/yahoo/client';
import { sendMessage as sendInstagram } from '../../../channels/providers/instagram/client';
import { sendMessage as sendWhatsApp } from '../../../channels/providers/whatsapp/client';
import type { ServerConfig } from '../../../server/config';
import { runtimeComplete } from '../../../server/services/ai/runtimeClient';
import { chunkBusinessProfile, chunkText } from '../../../server/services/ai-agent/knowledgeIndex/chunker';
import { androidRingData } from '../../../server/services/push/callRing';
import { teamCallAndroidRingData, teamCallVoipPayload } from '../../../server/services/push/teamCallRing';
import { subjectFromBody } from '../../../server/services/platformSupport/text';
import { cutPoint, cutText } from '../../../shared/cutText';
import { wholeJson } from '../../../shared/wholeJson';

const HALF = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

describe('cutText', () => {
  it('leaves out the character the limit falls inside of', () => {
    const text = `${'س'.repeat(79)}😀 خرید`;
    expect(cutText(text, 80)).toBe('س'.repeat(79));
    expect(cutText(text, 81)).toBe(`${'س'.repeat(79)}😀`);
    expect(cutText(text, 79)).toBe('س'.repeat(79));
  });

  it('gives short text and text without such characters back as slice does', () => {
    expect(cutText('سلام', 80)).toBe('سلام');
    expect(cutText('😀', 2)).toBe('😀');
    expect(cutText('abc', 2)).toBe('ab');
    expect(cutText('', 5)).toBe('');
    expect(cutText('abc', 0)).toBe('');
    expect(cutPoint('😀', 1)).toBe(0);
  });
});

describe('the knowledge base chunker', () => {
  it('splits a long paragraph between characters and loses none', () => {
    for (const pad of [0, 1]) {
      const text = 'x'.repeat(pad) + '😀'.repeat(6_000);
      const chunks = chunkText(text);
      expect(chunks.length).toBeGreaterThan(1);
      expect(chunks.filter((c) => HALF.test(c.content))).toEqual([]);
      expect(chunks.map((c) => c.content).join('')).toBe(text);
    }
  });

  it('overlaps and cuts a profile between characters', () => {
    const paragraph = (pad: number) => 'y'.repeat(pad) + '😀'.repeat(1_500);
    for (const pad of [0, 1]) {
      const chunks = chunkText([paragraph(pad), paragraph(pad), paragraph(pad)].join('\n\n'));
      expect(chunks.length).toBeGreaterThan(1);
      expect(chunks.filter((c) => HALF.test(c.content))).toEqual([]);
      expect(HALF.test(chunkBusinessProfile('z'.repeat(pad) + '😀'.repeat(3_000))[0].content)).toBe(false);
    }
  });
});

describe('a Yahoo mail', () => {
  const mail = (body: string, subject = 'سلام') => simpleParser([
    'From: a@example.com', 'To: b@example.com', 'Message-ID: <m1@example.com>',
    `Subject: =?utf-8?B?${Buffer.from(subject).toString('base64')}?=`,
    'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: base64', '',
    Buffer.from(body).toString('base64'), '',
  ].join('\r\n'));

  it('has a snippet of whole characters', async () => {
    const parsed = toYahooParsedMessage(1, await mail(`${'a'.repeat(199)}😀 the rest`));
    expect(parsed.snippet).toBe('a'.repeat(199));
    expect(parsed.textBody).toContain('😀');
  });

  it('is read without the NULs in its subject and text', async () => {
    const parsed = toYahooParsedMessage(1, await mail('H\u0000i\u0000', 'O\u0000K'));
    expect(parsed.textBody?.trim()).toBe('Hi');
    expect(parsed.snippet?.trim()).toBe('Hi');
    expect(parsed.subject).toBe('OK');
  });
});

describe('a support thread subject', () => {
  it('is cut between characters', () => {
    expect(subjectFromBody(`${'s'.repeat(78)}😀 more`)).toBe(`${'s'.repeat(78)}…`);
  });
});

describe('a document sent out', () => {
  const sent: string[] = [];
  const answer = (body: unknown) => vi.stubGlobal('fetch', vi.fn(async (_url: unknown, init?: RequestInit) => {
    sent.push(String(init?.body));
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  }));
  afterEach(() => {
    sent.length = 0;
    vi.unstubAllGlobals();
  });

  it('is what JSON.stringify writes, but for a NUL and half a character', () => {
    for (const value of [{ a: 'سلام 😀', b: [1, null, 'x\n"\\'] }, 'C:\\u0000\\ud83d', '\\\\ud83d', {}, null]) {
      expect(wholeJson(value)).toBe(JSON.stringify(value));
    }
    expect(JSON.parse(wholeJson({ ['k\ud83d']: 'a\u0000b\ud83d', c: ['\ude00😀'] }))).toEqual({ 'k\ufffd': 'a\ufffdb\ufffd', c: ['\ufffd😀'] });
  });

  it('to the AI runtime: a prompt whose quoted text was cut inside a character is still sent whole', async () => {
    answer({ ok: true, response: { text: 'ok', provider: 'openai', model: 'm' } });
    const config = { aiRuntimeBaseUrl: 'https://runtime.test', aiRuntimeInternalSecret: 'secret' } as unknown as ServerConfig;
    await runtimeComplete(config, { provider: 'openai', apiKey: 'k', model: 'm' }, { workspaceId: 'w', prompt: 'سلام 😀'.slice(0, 6) });
    expect(sent).toHaveLength(1);
    expect(sent[0]).not.toMatch(/\\ud[89a-f]/);
    expect(JSON.parse(sent[0]).request.prompt).toBe('سلام \ufffd');
  });

  it("to WhatsApp and Instagram: a button's label is cut between characters", async () => {
    const label = `${'d'.repeat(19)}😀 sales`;
    const replyMarkup = { inline_keyboard: [[{ text: label, callback_data: 'dept:1' }]] };
    answer({ messages: [{ id: 'm1' }], message_id: 'm1' });
    await sendWhatsApp(JSON.stringify({ phone_number_id: '1', access_token: 't' }), { chatId: '2', text: 'سلام', replyMarkup });
    await sendInstagram(JSON.stringify({ ig_account_id: '1', access_token: 't' }), { chatId: '2', text: 'سلام', replyMarkup });
    expect(JSON.parse(sent[0]).interactive.action.buttons[0].reply.title).toBe(`${'d'.repeat(19)}…`);
    expect(JSON.parse(sent[sent.length - 1]).message.quick_replies[0].title).toBe(`${'d'.repeat(19)}…`);
  });
});

describe('the names a ringing phone shows', () => {
  it('are cut between characters', () => {
    const name = `${'n'.repeat(119)}😀`;
    const call = {
      callId: 'c1', workspaceId: 'w1', workspaceName: name, channel: 'audio', callerName: name, callerUserId: 'u1',
      callerAvatarUrl: null, expiresAt: 1,
    } as unknown as Parameters<typeof teamCallVoipPayload>[0];
    const visitor = { callSessionId: 'c1', workspaceId: 'w1', workspaceName: name, channel: 'audio', caller: name, callerId: 'v1', expiresAt: 1 };
    const rung = [teamCallVoipPayload(call), teamCallAndroidRingData(call), androidRingData(visitor as Parameters<typeof androidRingData>[0])];
    expect(rung.map((data) => HALF.test(Object.values(data).join('|')))).toEqual([false, false, false]);
  });
});
