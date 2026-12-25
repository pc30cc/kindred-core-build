// @vitest-environment node
/**
 * The Yahoo poll (channels/mail/yahoo/client.ts) over the real IMAP library,
 * against a server on this machine that speaks just enough of the protocol:
 *
 *   - size, arrival time, envelope and numbering are read as the server gives
 *     them;
 *   - a connection the server resets, or stops answering on, ends that poll
 *     and nothing else: what was read before is returned, and the process,
 *     which serves every workspace's channels, goes on.
 */
import { createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const target = vi.hoisted(() => ({ port: 0 }));

vi.mock('imapflow', async (importOriginal) => {
  const real = await importOriginal<typeof import('imapflow')>();
  return {
    ...real,
    ImapFlow: class extends real.ImapFlow {
      constructor(options: ConstructorParameters<typeof real.ImapFlow>[0]) {
        super({ ...options, host: '127.0.0.1', port: target.port, secure: false, doSTARTTLS: false, socketTimeout: 500 });
      }
    },
  };
});

const { pollYahooInbox } = await import('../../../channels/mail/yahoo/client.js');

interface Mail { uid: number; size?: number; received: string; inReplyTo?: string }

const imap = {
  folders: {} as Record<string, Mail[]>,
  /** What happens instead of an answer when this mail is asked for. */
  at: null as { uid: number; does: 'reset' | 'stall' } | null,
};

const sourceOf = (mail: Mail) => [
  `Message-ID: <mail-${mail.uid}@example.test>`,
  'Date: Thu, 31 Dec 2099 23:59:00 +0000',
  'From: ali@example.test',
  `Subject: Mail ${mail.uid}`,
  '',
  `Body ${mail.uid}`,
].join('\r\n');

function answer(socket: Socket, folder: { path: string }, line: string): void {
  const say = (text: string) => socket.write(`${text}\r\n`);
  const [tag, ...words] = line.split(' ');
  const command = words.join(' ').toUpperCase();
  const mails = imap.folders[folder.path] ?? [];
  if (command === 'LIST "" ""') {
    say('* LIST (\\Noselect) "/" ""');
  } else if (command.startsWith('LIST')) {
    for (const path of Object.keys(imap.folders)) say(`* LIST (\\HasNoChildren) "/" "${path}"`);
  } else if (command.startsWith('SELECT')) {
    folder.path = words[1].replace(/"/g, '');
    say(`* ${(imap.folders[folder.path] ?? []).length} EXISTS`);
    say(`* OK [UIDVALIDITY ${folder.path === 'INBOX' ? 4200000001 : 7}] ok`);
  } else if (command.startsWith('UID SEARCH')) {
    say(`* SEARCH ${mails.map((m) => m.uid).join(' ')}`);
  } else if (command.startsWith('UID FETCH')) {
    const wanted = words[2].split(',').flatMap((part) => {
      const [from, to = from] = part.split(':').map(Number);
      return mails.filter((m) => m.uid >= from && m.uid <= to);
    });
    for (const mail of wanted) {
      const seq = mails.indexOf(mail) + 1;
      if (!command.includes('BODY')) {
        const envelope = `ENVELOPE (NIL "Mail" NIL NIL NIL NIL NIL NIL ${mail.inReplyTo ? `"${mail.inReplyTo}"` : 'NIL'} "<mail-${mail.uid}@example.test>")`;
        say(`* ${seq} FETCH (UID ${mail.uid} RFC822.SIZE ${mail.size ?? 500} INTERNALDATE "${mail.received}"${command.includes('ENVELOPE') ? ` ${envelope}` : ''})`);
        continue;
      }
      if (imap.at?.uid === mail.uid) {
        if (imap.at.does === 'reset') socket.resetAndDestroy();
        return;
      }
      const source = sourceOf(mail);
      say(`* ${seq} FETCH (UID ${mail.uid} BODY[] {${Buffer.byteLength(source)}}\r\n${source})`);
    }
  }
  say(`${tag} OK done`);
}

let server: Server;

beforeEach(async () => {
  imap.at = null;
  server = createServer((socket) => {
    const folder = { path: 'INBOX' };
    let received = '';
    socket.on('error', () => {});
    socket.on('data', (chunk) => {
      received += chunk.toString();
      for (let end = received.indexOf('\r\n'); end >= 0; end = received.indexOf('\r\n')) {
        const line = received.slice(0, end);
        received = received.slice(end + 2);
        if (!socket.destroyed) answer(socket, folder, line);
      }
    });
    socket.write('* OK [CAPABILITY IMAP4rev1 SASL-IR AUTH=XOAUTH2] ready\r\n');
  });
  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
  target.port = (server.address() as AddressInfo).port;
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(async () => {
  vi.restoreAllMocks();
  await new Promise((closed) => server.close(closed));
});

const poll = (opts: Parameters<typeof pollYahooInbox>[2]) => pollYahooInbox('support@acme.test', 'token', opts);
const received = '20-Dec-2026 09:30:00 +0000';

describe('the Yahoo poll over a real IMAP connection', () => {
  it('reads what the server says of each mail', async () => {
    imap.folders = {
      INBOX: [{ uid: 1001, received }, { uid: 1002, received, size: 41 * 1024 * 1024 }, { uid: 1003, received }],
      Bulk: [{ uid: 5, received }, { uid: 6, received, inReplyTo: '<ours@acme.test>' }],
    };
    const first = await poll({ sinceUid: 1000, spam: { sinceUid: null } });
    expect(first.messages.map((m) => [m.uid, m.messageIdHeader, m.date])).toEqual([[1001, '<mail-1001@example.test>', '2026-12-20T09:30:00.000Z']]);
    // The next mail is too large to be read beside another.
    expect(first).toMatchObject({ lastUid: 1001, more: true, uidValidity: 4200000001 });
    expect(first.spam).toMatchObject({ lastUid: 6, more: false, uidValidity: 7 });
    expect(first.spam!.messages.map((m) => m.uid)).toEqual([6]);

    const second = await poll({ sinceUid: 1001, uidValidity: 4200000001 });
    expect(second.messages.map((m) => m.uid)).toEqual([1002]);
    expect(second).toMatchObject({ lastUid: 1002, more: true, spam: null });
  });

  it.each(['reset', 'stall'] as const)('a connection lost to a %s ends that poll only, keeping what was read', async (does) => {
    imap.folders = { INBOX: [1, 2, 3, 4].map((uid) => ({ uid, received })) };
    imap.at = { uid: 3, does };
    const result = await poll({ sinceUid: null });
    expect(result.messages.map((m) => m.uid)).toEqual([1, 2]);
    expect(result).toMatchObject({ lastUid: 2, more: true });

    // With nothing read it is a failed poll, and says why.
    await expect(poll({ sinceUid: 2 })).rejects.toMatchObject({ code: does === 'stall' ? 'yahoo_timeout' : 'yahoo_imap_error' });
  });
});
