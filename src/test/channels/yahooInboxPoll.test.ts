// @vitest-environment node
/* eslint-disable @typescript-eslint/no-explicit-any -- the IMAP, database and Core test doubles are intentionally untyped. */
/**
 * The Yahoo poll (channels/mail/yahoo/client.ts, worker/channels/index.ts),
 * against an IMAP mailbox held in memory:
 *
 *   - one poll reads at most `maxMessages` and a bounded number of bytes,
 *     oldest first, and the next one goes on where it stopped: a backlog is
 *     read whole, in turns;
 *   - a connection lost half-way keeps what was read before it;
 *   - replies filed as spam are found behind any number of spam mails;
 *   - a mail's time is when Yahoo received it, not the sender's clock;
 *   - a checkpoint holds only for the numbering it was read under
 *     (UIDVALIDITY): once the server numbers a folder anew, it is read as if
 *     for the first time;
 *   - while a backlog lasts the worker polls again soon;
 *   - a mail or a file Core cannot take for a passing reason is tried again a
 *     limited number of times, and one it can never take is passed: the poll
 *     goes on, and a row says what is missing.
 */
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { CORE_INTERNAL_SERVICE_NAME, INTERNAL_CHANNEL_ROUTES } from '../../../shared/channels/internalRoutes.js';

interface FakeMail {
  uid: number;
  /** What the server says the mail weighs (RFC822.SIZE). */
  size?: number;
  internalDate?: Date;
  date?: string;
  inReplyTo?: string;
  /** Header lines of its own, besides the usual ones. */
  headers?: string[];
  /** Reading its source breaks the connection. */
  breaks?: boolean;
  /** The connection closes once it has been read. */
  closesAfter?: boolean;
  /** Files, by name; every one of them holds its own name. */
  files?: string[];
}

const imap = vi.hoisted(() => ({
  folders: {} as Record<string, FakeMail[]>,
  /** A folder's UIDVALIDITY; 100 unless the test says otherwise. */
  validity: {} as Record<string, number>,
  /** Every mail downloaded, as `folder:uid`. */
  downloads: [] as string[],
  logoutFails: false,
}));

function sourceOf(mail: FakeMail): Buffer {
  const parts = (mail.files ?? []).map((name) => [
    '--part', 'Content-Type: application/json', `Content-Disposition: attachment; filename="${name}"`, '', name,
  ].join('\r\n'));
  return Buffer.from([
    ...(parts.length ? ['Content-Type: multipart/mixed; boundary=part'] : []),
    ...(mail.headers ?? [`Message-ID: <mail-${mail.uid}@example.test>`]),
    `Date: ${mail.date ?? 'Tue, 01 Dec 2026 10:00:00 +0000'}`,
    'From: ali@example.test',
    'To: support@acme.test',
    `Subject: Mail ${mail.uid}`,
    ...(mail.inReplyTo ? [`In-Reply-To: ${mail.inReplyTo}`] : []),
    '',
    ...(parts.length ? ['--part', 'Content-Type: text/plain', '', `Body ${mail.uid}`, ...parts, '--part--'] : [`Body ${mail.uid}`]),
  ].join('\r\n'));
}

vi.mock('imapflow', () => ({
  ImapFlow: class {
    path = 'INBOX';
    broken = false;
    /** Closed between two commands: reads answer nothing rather than fail (yahooInboxConnection.test.ts). */
    closed = false;
    on() {}
    get mails() { return imap.folders[this.path] ?? []; }
    get mailbox() { return !this.closed && { exists: this.mails.length, uidValidity: BigInt(imap.validity[this.path] ?? 100) }; }
    async connect() {}
    async getMailboxLock(path: string) { this.check(); this.path = path; return { release() {} }; }
    async list() { this.check(); return Object.keys(imap.folders).map((path) => ({ path, name: path })); }
    // Newest first, as a server may: the order is not the protocol's promise.
    async search(query: { uid?: string; seq?: string }) {
      this.check();
      const uids = this.mails.map((m) => m.uid).sort((a, b) => a - b);
      const from = Number((query.uid ?? query.seq)!.split(':')[0]);
      if (query.seq) return uids.slice(from - 1).reverse();
      const found = uids.filter((uid) => uid >= from);
      return (found.length ? found : uids.slice(-1)).reverse();
    }
    async fetchAll(range: string, query: { envelope?: boolean }) {
      if (this.closed) return [];
      this.check();
      const wanted = new Set(range.split(',').map(Number));
      return this.mails.filter((m) => wanted.has(m.uid)).map((m) => ({
        uid: m.uid, size: m.size ?? 1000, internalDate: m.internalDate, ...(query.envelope ? { envelope: { inReplyTo: m.inReplyTo } } : {}),
      }));
    }
    async fetchOne(uid: string, query: { source?: boolean }) {
      if (this.closed) return undefined;
      this.check();
      const mail = this.mails.find((m) => m.uid === Number(uid));
      if (!mail) return false;
      if (!query.source) return { uid: mail.uid, size: mail.size ?? 1000, internalDate: mail.internalDate, envelope: { inReplyTo: mail.inReplyTo, messageId: `<mail-${mail.uid}@example.test>`, from: [{ address: 'ali@example.test' }] } };
      if (mail.breaks) { this.broken = true; this.check(); }
      imap.downloads.push(`${this.path}:${mail.uid}`);
      this.closed = !!mail.closesAfter;
      return { uid: mail.uid, source: sourceOf(mail) };
    }
    check() { if (this.broken || this.closed) throw new Error('Connection not available'); }
    async logout() { this.check(); if (imap.logoutFails) throw new Error('Connection not available'); }
    async close() {}
  },
}));
vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => ({}),
  getAnonClient: () => ({}),
}));
vi.mock('../../../server/lib/pluginCrypto.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  decryptPluginSecret: () => 'refresh-token',
}));
vi.mock('../../../channels/mail/yahoo/client.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  createYahooAdapter: () => ({ refreshAccessToken: async () => ({ accessToken: 'access', refreshToken: null, expiresInSeconds: 3600 }) }),
}));

const { pollYahooInbox, YAHOO_POLL_MAX_BYTES } = await import('../../../channels/mail/yahoo/client.js');
const { __channelsWorkerTesting } = await import('../../../worker/channels/index.js');

const mails = (first: number, last: number, extra: Partial<FakeMail> = {}): FakeMail[] =>
  Array.from({ length: last - first + 1 }, (_, i) => ({ uid: first + i, ...extra }));
const range = (first: number, last: number) => mails(first, last).map((m) => m.uid);
const poll = (opts: Parameters<typeof pollYahooInbox>[2]) => pollYahooInbox('support@acme.test', 'token', opts);

beforeEach(() => {
  imap.folders = {};
  imap.validity = {};
  imap.downloads = [];
  imap.logoutFails = false;
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('one poll of the inbox', () => {
  it('past a checkpoint, reads the oldest maxMessages and leaves the rest to the next poll', async () => {
    imap.folders.INBOX = [...mails(990, 1000), ...mails(1001, 1060)];
    const first = await poll({ sinceUid: 1000, maxMessages: 25 });
    expect(first.messages.map((m) => m.uid)).toEqual(range(1001, 1025));
    expect(first).toMatchObject({ lastUid: 1025, more: true });
    expect(imap.downloads).toHaveLength(25);

    const second = await poll({ sinceUid: first.lastUid, maxMessages: 25 });
    const third = await poll({ sinceUid: second.lastUid, maxMessages: 25 });
    expect([...second.messages, ...third.messages].map((m) => m.uid)).toEqual(range(1026, 1060));
    expect(third).toMatchObject({ lastUid: 1060, more: false });

    const idle = await poll({ sinceUid: third.lastUid, maxMessages: 25 });
    expect(idle).toMatchObject({ messages: [], lastUid: 1060, more: false });
  });

  it('with no checkpoint, reads the newest maxMessages', async () => {
    imap.folders.INBOX = mails(1, 40);
    const first = await poll({ sinceUid: null, maxMessages: 25 });
    expect(first.messages.map((m) => m.uid)).toEqual(range(16, 40));
    expect(first).toMatchObject({ lastUid: 40, more: false });
  });

  it('stops before the mail that would pass the byte limit', async () => {
    imap.folders.INBOX = mails(1, 6, { size: Math.floor(YAHOO_POLL_MAX_BYTES * 0.4) });
    const first = await poll({ sinceUid: null, maxMessages: 25 });
    const second = await poll({ sinceUid: 2, maxMessages: 25 });
    expect(first.messages.map((m) => m.uid)).toEqual([1, 2]);
    expect(first).toMatchObject({ lastUid: 2, more: true });
    expect(second.messages.map((m) => m.uid)).toEqual([3, 4]);
  });

  it('reads a mail above the byte limit alone', async () => {
    imap.folders.INBOX = [{ uid: 5 }, { uid: 6, size: YAHOO_POLL_MAX_BYTES * 2 }, { uid: 7 }];
    const polls = [];
    for (let since = 4; since < 7;) {
      const result = await poll({ sinceUid: since, maxMessages: 25 });
      polls.push(result.messages.map((m) => m.uid));
      since = result.lastUid!;
    }
    expect(polls).toEqual([[5], [6], [7]]);
  });

  it('keeps what was read before the connection was lost', async () => {
    imap.folders.INBOX = [...mails(1, 3), { uid: 4, breaks: true }, { uid: 5 }];
    const result = await poll({ sinceUid: null, maxMessages: 25, spam: { sinceUid: null } });
    expect(result.messages.map((m) => m.uid)).toEqual([1, 2, 3]);
    expect(result).toMatchObject({ lastUid: 3, more: true, spam: null });
    // With nothing read, it is a failed poll.
    await expect(poll({ sinceUid: 3, maxMessages: 25 })).rejects.toMatchObject({ code: 'yahoo_imap_error' });
  });

  it('passes over no mail when the connection closed between two of them', async () => {
    imap.folders.INBOX = [...mails(1, 2), { uid: 3, closesAfter: true }, ...mails(4, 10)];
    const inbox = await poll({ sinceUid: null, maxMessages: 25, spam: { sinceUid: null } });
    expect(inbox.messages.map((m) => m.uid)).toEqual([1, 2, 3]);
    expect(inbox).toMatchObject({ lastUid: 3, more: true, spam: null });

    const reply = { inReplyTo: '<ours@acme.test>' };
    imap.folders = { INBOX: mails(1, 2), Bulk: [{ uid: 1, ...reply, closesAfter: true }, ...mails(2, 5, reply)] };
    const spam = await poll({ sinceUid: null, maxMessages: 25, spam: { sinceUid: null } });
    expect(spam).toMatchObject({ lastUid: 2, spam: null });
  });

  it('keeps what was read when only the goodbye fails', async () => {
    imap.folders.INBOX = mails(1, 3);
    imap.logoutFails = true;
    await expect(poll({ sinceUid: null, maxMessages: 25 })).resolves.toMatchObject({ lastUid: 3, more: false });
  });
});

describe('a mail unlike the others', () => {
  it('is handed on as its envelope when it cannot be parsed, and the mail behind it is read', async () => {
    // A header block past what the parser takes.
    const headers = Array.from({ length: 1_200 }, (_, i) => `X-Filler-${i}: ${'y'.repeat(900)}`);
    const read = (folder: { messages: Array<{ uid: number; unreadable?: boolean }> }) => folder.messages.map((m) => [m.uid, !!m.unreadable]);
    imap.folders = { INBOX: [{ uid: 1, headers }, ...mails(2, 3)], Bulk: [{ uid: 7, headers, inReplyTo: '<ours@acme.test>' }] };
    const result = await poll({ sinceUid: null, spam: { sinceUid: null } });
    expect(read(result)).toEqual([[1, true], [2, false], [3, false]]);
    expect(result.messages[0]).toMatchObject({ messageIdHeader: '<mail-1@example.test>', fromAddress: 'ali@example.test', textBody: null });
    expect(read(result.spam!)).toEqual([[7, true]]);
    expect(result).toMatchObject({ lastUid: 3, spam: { lastUid: 7 } });

    // Alone, and with the connection lost right after it.
    imap.folders.INBOX = [{ uid: 1, headers }, { uid: 2, breaks: true }];
    const alone = await poll({ sinceUid: null });
    expect(read(alone)).toEqual([[1, true]]);
    expect(alone).toMatchObject({ lastUid: 1, more: true });
  });

  it('is read without the NULs in its ids and addresses, and an empty id is none', async () => {
    imap.folders.INBOX = [
      { uid: 1, headers: ['Message-ID: <a\0b@x.test>', 'References: <r\0oot@x.test>', 'Cc: =?utf-8?Q?a=00b?=@c.test', 'Reply-To: =?utf-8?Q?a=00b?=@c.test'], inReplyTo: '<o\0urs@x.test>' },
      { uid: 2, headers: ['Message-ID: \0', 'References: <>'], inReplyTo: '<>' },
    ];
    const { messages: [first, second] } = await poll({ sinceUid: null });
    expect(first).toMatchObject({
      messageIdHeader: '<ab@x.test>', references: ['<root@x.test>'], inReplyTo: '<ours@x.test>', ccAddresses: ['ab@c.test'], replyToAddresses: ['ab@c.test'],
    });
    expect(second).toMatchObject({ messageIdHeader: null, references: [], inReplyTo: null });
  });
});

describe('replies filed as spam', () => {
  it('are found behind a flood of spam, and nothing else is downloaded', async () => {
    imap.folders = {
      INBOX: [],
      Bulk: [...mails(90, 100), { uid: 101, inReplyTo: '<ours@acme.test>' }, ...mails(102, 500), { uid: 501, inReplyTo: '<ours@acme.test>' }],
    };
    const found: number[] = [];
    let since: number | null = 100;
    for (let i = 0; i < 5; i++) {
      const { spam } = await poll({ sinceUid: null, maxMessages: 25, spam: { sinceUid: since } });
      found.push(...spam!.messages.map((m) => m.uid));
      since = spam!.lastUid;
      if (!spam!.more) break;
    }
    expect(found).toEqual([101, 501]);
    expect(since).toBe(501);
    expect(imap.downloads).toEqual(['Bulk:101', 'Bulk:501']);
  });
});

describe('a folder the server numbered anew', () => {
  it('is read as if for the first time, the inbox and the spam folder each on its own', async () => {
    imap.folders = { INBOX: mails(1, 5), Bulk: mails(1, 3, { inReplyTo: '<ours@acme.test>' }) };
    imap.validity = { INBOX: 200, Bulk: 100 };
    const inboxNew = await poll({ sinceUid: 1200, uidValidity: 100, spam: { sinceUid: 2, uidValidity: 100 } });
    expect(inboxNew.messages.map((m) => m.uid)).toEqual(range(1, 5));
    expect(inboxNew).toMatchObject({ lastUid: 5, uidValidity: 200, spam: { lastUid: 3, uidValidity: 100 } });
    expect(inboxNew.spam!.messages.map((m) => m.uid)).toEqual([3]);

    imap.validity = { INBOX: 200, Bulk: 300 };
    const spamNew = await poll({ sinceUid: 5, uidValidity: 200, spam: { sinceUid: 900, uidValidity: 100 } });
    expect(spamNew).toMatchObject({ messages: [], lastUid: 5, uidValidity: 200, spam: { lastUid: 3, uidValidity: 300 } });
    expect(spamNew.spam!.messages.map((m) => m.uid)).toEqual(range(1, 3));
  });

  it('keeps a checkpoint whose numbering was never recorded', async () => {
    imap.folders.INBOX = mails(1, 12);
    const result = await poll({ sinceUid: 10 });
    expect(result.messages.map((m) => m.uid)).toEqual([11, 12]);
    expect(result).toMatchObject({ lastUid: 12, uidValidity: 100 });
  });
});

describe('the time of a mail', () => {
  it('is when Yahoo received it, whatever its Date header says', async () => {
    const internalDate = new Date('2026-12-20T09:30:00Z');
    imap.folders.INBOX = [{ uid: 1, internalDate, date: 'Thu, 31 Dec 2099 23:59:00 +0000' }];
    const result = await poll({ sinceUid: null });
    expect(result.messages[0].date).toBe('2026-12-20T09:30:00.000Z');
  });

  it('is its Date header when the server gives no time', async () => {
    imap.folders.INBOX = [{ uid: 1, date: 'Tue, 01 Dec 2026 10:00:00 +0000' }];
    const result = await poll({ sinceUid: null });
    expect(result.messages[0].date).toBe('2026-12-01T10:00:00.000Z');
  });
});

describe('the worker', () => {
  const INTEGRATION_ID = '0d2c6f0e-8a4b-4c9d-9e1f-2a3b4c5d6e7f';
  const calls: Array<{ path: string; body: any }> = [];
  /** Message ids Core cannot store just now. */
  const refused = new Set<string>();
  /** Message ids whose content Core can never store. */
  const unstorable = new Set<string>();
  /** File names whose upload fails just now, and the files Core has. */
  const refusedFiles = new Set<string>();
  const files: Array<{ message: string; name: string; type: string; sentAs: string; missing: boolean; bytes: string }> = [];
  const known = new Set<string>();
  let server: { url: string; close: () => Promise<void> };
  let job: Record<string, any> | null;

  const sb = {
    rpc: async (fn: string) => {
      const claimed = fn === 'claim_channel_jobs' && job ? [structuredClone(job)] : [];
      job = null;
      return { data: claimed, error: null };
    },
    from: (table: string) => {
      const row = table === 'channel_integrations' ? { installation_id: 'inst', status: 'connected' }
        : table === 'plugin_secrets' ? { algorithm: 'aes', nonce: 'n', ciphertext: 'c', auth_tag: 't' } : null;
      const b: any = new Proxy({}, {
        get: (_t, prop) => {
          if (prop === 'maybeSingle') return async () => ({ data: row, error: null });
          if (prop === 'then') return (resolve: (v: unknown) => void) => resolve({ data: [{ id: 'job' }], error: null });
          return () => b;
        },
      });
      return b;
    },
  };

  beforeAll(async () => {
    Object.assign(process.env, {
      YAHOO_OAUTH_CLIENT_ID: 'client',
      YAHOO_OAUTH_CLIENT_SECRET: 'secret',
      YAHOO_OAUTH_REDIRECT_URI: 'https://app.test/cb',
    });
    const app = express();
    app.use(express.json());
    app.get('/internal/channels/ready', (_req, res) => {
      res.json({ ok: true, service: CORE_INTERNAL_SERVICE_NAME, build: 'test', routes: INTERNAL_CHANNEL_ROUTES });
    });
    app.post('/internal/channels/yahoo/attachment-ingest', express.raw({ type: '*/*' }), (req, res) => {
      const { message_id: message, filename: name, content_type: type, failed } = req.query as Record<string, string>;
      if (refusedFiles.has(name) && !failed) return void res.status(502).json({ error: 'attachment_upload_failed' });
      files.push({ message, name, type, sentAs: req.header('content-type')!, missing: failed === '1', bytes: Buffer.isBuffer(req.body) ? String(req.body) : '' });
      res.json({ ok: true });
    });
    app.post(/^\/internal\/channels\/.+/, (req, res) => {
      calls.push({ path: req.path.replace('/internal/channels/yahoo/', ''), body: req.body });
      if (refused.has(req.body?.message?.external_message_id)) return void res.status(500).json({ error: 'yahoo_upsert_failed' });
      const id = req.body?.message?.external_message_id;
      if (unstorable.has(id) && !req.body.content_missing) return void res.status(422).json({ error: 'mail_not_storable' });
      if (known.has(id)) {
        const stored_attachments = files.filter((f) => f.message === id && !f.missing).map((f) => ({ filename: f.name, content_id: null }));
        return void res.json({ thread_id: 't', message_id: id, is_new_message: false, stored_attachments });
      }
      if (id) known.add(id);
      res.json({ ok: true, thread_id: 't', message_id: id ?? 'm', is_new_message: true });
    });
    server = await new Promise((resolve) => {
      const s = app.listen(0, () => resolve({
        url: `http://127.0.0.1:${(s.address() as AddressInfo).port}`,
        close: () => new Promise<void>((done) => s.close(() => done())),
      }));
    });
  });
  afterAll(() => server.close());
  beforeEach(() => {
    calls.length = 0;
    refused.clear();
    unstorable.clear();
    refusedFiles.clear();
    known.clear();
    files.length = 0;
    __channelsWorkerTesting.configure({ sb, coreBaseUrl: server.url, coreSecret: 'internal-secret-value' });
  });

  /** One run of the poll job; answers what it asked Core to schedule next. */
  async function run(sinceUid: number, extra: Record<string, unknown> = {}) {
    job = {
      id: 'job', provider: 'yahoo', job_type: 'yahoo_poll_inbox', workspace_id: 'ws-1', integration_id: INTEGRATION_ID,
      status: 'running', attempt_count: 1, max_attempts: 8, claim_token: 'token',
      payload: { email_address: 'support@acme.test', since_uid: sinceUid, ...extra },
    };
    await __channelsWorkerTesting.processBatch();
    return calls.filter((c) => c.path === 'reschedule-poll').at(-1)!.body as { since_uid: number; delay_ms: number; held: Array<{ uid: number; tries: number }> };
  }
  /** Poll after poll, each with what the one before scheduled, until the checkpoint reaches `uid`; answers how many. */
  async function runUntil(uid: number, sinceUid: number) {
    let next: Record<string, unknown> & { since_uid: number } = await run(sinceUid);
    let polls = 1;
    for (; next.since_uid < uid && polls < 40; polls++) next = await run(next.since_uid, next);
    return polls;
  }
  const stored = () => calls.filter((c) => c.path === 'upsert-thread-message')
    .map((c) => [c.body.message.external_message_id, !!c.body.content_missing] as const);
  const checkpoints = () => calls.filter((c) => c.path === 'poll-checkpoint').map((c) => c.body);

  it('stores all of it in order, polling again soon until it is done', async () => {
    imap.folders.INBOX = mails(1001, 1060);
    const next = [];
    let since = 1000;
    for (let i = 0; i < 3; i++) {
      next.push(await run(since));
      since = next[i].since_uid;
    }
    expect(calls.filter((c) => c.path === 'upsert-thread-message').map((c) => c.body.message.external_message_id))
      .toEqual(range(1001, 1060).map((uid) => `<mail-${uid}@example.test>`));
    expect(next.map((n) => n.since_uid)).toEqual([1025, 1050, 1060]);
    expect(next.map((n) => n.delay_ms)).toEqual([5_000, 5_000, 75_000]);
  });

  it('waits the usual time when the next mail is one Core could not store', async () => {
    imap.folders.INBOX = mails(1001, 1060);
    refused.add('<mail-1001@example.test>');
    expect(await run(1000)).toMatchObject({ since_uid: 1000, delay_ms: 75_000 });
    // So does the other folder's backlog: the tries of the mail held back last as long as they should.
    imap.folders = { INBOX: mails(1001, 1001), Bulk: mails(1, 400, { inReplyTo: '<ours@acme.test>' }) };
    expect(await run(1000, { spam_since_uid: 1 })).toMatchObject({ since_uid: 1000, delay_ms: 75_000 });
  });

  it('keeps each checkpoint with the numbering it was read under', async () => {
    imap.folders = { INBOX: mails(1, 5), Bulk: mails(1, 3) };
    imap.validity = { INBOX: 200, Bulk: 300 };
    // Recorded for a checkpoint from before it was kept, with nothing new to read.
    expect(await run(5, { spam_since_uid: 3 })).toMatchObject({ since_uid: 5, uid_validity: 200, spam_since_uid: 3, spam_uid_validity: 300, delay_ms: 75_000 });
    expect(checkpoints()).toEqual([{ integration_id: INTEGRATION_ID, last_uid: 5, uid_validity: 200, last_spam_uid: 3, spam_uid_validity: 300 }]);

    // Unchanged: nothing is written.
    calls.length = 0;
    await run(5, { uid_validity: 200, spam_since_uid: 3, spam_uid_validity: 300 });
    expect(checkpoints()).toEqual([]);

    // Numbered anew: read again from its newest mail, and stored under the new numbering.
    calls.length = 0;
    imap.validity.INBOX = 201;
    expect(await run(1200, { uid_validity: 200, spam_since_uid: 3, spam_uid_validity: 300 })).toMatchObject({ since_uid: 5, uid_validity: 201 });
    expect(calls.filter((c) => c.path === 'upsert-thread-message')).toHaveLength(5);
    expect(checkpoints()).toEqual([{ integration_id: INTEGRATION_ID, last_uid: 5, uid_validity: 201 }]);
  });

  it('keeps the old pair until a mail of the new numbering is stored', async () => {
    imap.folders.INBOX = mails(1, 2);
    imap.validity.INBOX = 201;
    refused.add('<mail-1@example.test>');
    expect(await run(1200, { uid_validity: 200 })).toMatchObject({ since_uid: 1200, uid_validity: 200 });
    expect(checkpoints()).toEqual([]);
  });

  it('goes past a mail Core can never store, and leaves a row in its place', async () => {
    imap.folders.INBOX = mails(1001, 1003);
    unstorable.add('<mail-1002@example.test>');
    expect(await run(1000)).toMatchObject({ since_uid: 1003, held: [] });
    expect(stored()).toEqual([
      ['<mail-1001@example.test>', false],
      ['<mail-1002@example.test>', false],
      ['<mail-1002@example.test>', true],
      ['<mail-1003@example.test>', false],
    ]);
    const row = calls.find((c) => c.body.content_missing)!.body;
    expect(row).toMatchObject({ subject: 'Mail 1002', message: { from_address: 'ali@example.test', text_body: null, html_body: null, snippet: null } });
    expect(vi.mocked(console.error).mock.calls.map((c) => c.join(' ')).filter((line) => line.includes('uid 1002')))
      .toEqual([expect.stringContaining(`mailbox ${INTEGRATION_ID}`)]);
    expect(vi.mocked(console.error).mock.calls.flat().join(' ')).not.toMatch(/Body 1002|Mail 1002/);
  });

  it('tries a mail Core fails on a limited number of times, counted with the checkpoint', async () => {
    imap.folders.INBOX = mails(1001, 1003);
    refused.add('<mail-1002@example.test>');
    const first = await run(1000);
    expect(first).toMatchObject({ since_uid: 1001, held: [{ uid: 1002, uid_validity: 100, tries: 1 }] });
    expect(await run(1001, first)).toMatchObject({ since_uid: 1001, held: [{ uid: 1002, uid_validity: 100, tries: 2 }] });
    // Stored on a later try: nothing is held any more.
    refused.clear();
    expect(await run(1001, { ...first, held: [{ uid: 1002, uid_validity: 100, tries: 2 }] })).toMatchObject({ since_uid: 1003, held: [] });

    calls.length = 0;
    known.clear();
    refused.add('<mail-1002@example.test>');
    expect(await runUntil(1003, 1000)).toBe(12);
    // A count belongs to the numbering it was made under.
    known.clear();
    imap.validity.INBOX = 101;
    expect(await run(1001, { uid_validity: 100, held: [{ uid: 1002, uid_validity: 100, tries: 11 }] }))
      .toMatchObject({ held: [{ uid: 1002, uid_validity: 101, tries: 1 }] });
  });

  it('sends a file again after a failed upload, also of a mail Core knows, and each file once', async () => {
    imap.folders.INBOX = [{ uid: 1001, files: ['invoice.pdf', 'data.json', 'data.json'] }];
    refusedFiles.add('data.json');
    const first = await run(1000);
    expect(first).toMatchObject({ since_uid: 1000, held: [{ uid: 1001, tries: 1 }] });
    refusedFiles.clear();
    expect(await run(1000, first)).toMatchObject({ since_uid: 1001, held: [] });
    expect(files.map((f) => [f.name, f.bytes])).toEqual([
      ['invoice.pdf', 'invoice.pdf'], ['data (2).json', 'data.json'], ['data.json', 'data.json'],
    ]);
    // The bytes as they are: a .json file is not a body for the server to parse.
    expect(files.every((f) => f.sentAs === 'application/octet-stream' && f.type === 'application/json')).toBe(true);
  });

  it('notes a file it could never send, and goes on', async () => {
    imap.folders.INBOX = [{ uid: 1001, files: ['invoice.pdf'] }, { uid: 1002 }];
    refusedFiles.add('invoice.pdf');
    expect(await runUntil(1002, 1000)).toBe(12);
    expect(files.map((f) => [f.name, f.missing])).toEqual([['invoice.pdf', true]]);
    expect(stored().some(([, missing]) => missing)).toBe(false);
  });
});
