// @vitest-environment node
/** Reading a Yahoo folder: one mail that cannot be read does not hold back the ones behind it. */
import { expect, it, vi } from 'vitest';

const inbox = vi.hoisted(() => new Map<number, string>());

vi.mock('imapflow', () => ({
  ImapFlow: class {
    mailbox = { exists: inbox.size };
    on = () => this;
    connect = async () => undefined;
    logout = async () => undefined;
    close = async () => undefined;
    getMailboxLock = async () => ({ release: () => undefined });
    search = async () => [...inbox.keys()];
    fetchAll = async (range: string) => range.split(',').map((uid) => ({ uid: Number(uid), size: inbox.get(Number(uid))!.length }));
    fetchOne = async (uid: string, query: { source?: boolean }) =>
      query.source ? { source: Buffer.from(inbox.get(Number(uid))!) } : { envelope: { subject: 'broken', from: [{ address: 'sara@example.com' }] } };
  },
}));
vi.mock('mailparser', async (importOriginal) => {
  const real = await importOriginal<typeof import('mailparser')>();
  return {
    ...real,
    simpleParser: async (source: Buffer) => {
      if (source.includes('broken')) throw new Error('Unexpected end of input');
      return real.simpleParser(source);
    },
  };
});

const { pollYahooInbox } = await import('../../../channels/mail/yahoo/client');

it('a mail that breaks the parser is shown by its envelope, and the mark moves past it', async () => {
  const mail = (subject: string) => `From: Sara <sara@example.com>\r\nSubject: ${subject}\r\n\r\nHello`;
  inbox.set(5, mail('First')).set(6, mail('broken')).set(7, mail('Third'));
  const { messages, lastUid } = await pollYahooInbox('shop@yahoo.com', 'token', { sinceUid: 4 });
  expect(messages.map((message) => [message.uid, message.subject])).toEqual([[5, 'First'], [6, 'broken'], [7, 'Third']]);
  expect(lastUid).toBe(7);
});
