// @vitest-environment node
/**
 * A mail read from a Yahoo mailbox carries where it asks to be answered
 * (Reply-To), and the Channels Worker hands it to Core with the message.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

const mails = vi.hoisted(() => new Map<number, string>());

vi.mock('imapflow', () => ({
  ImapFlow: class {
    mailbox = { exists: mails.size };
    on() {}
    async connect() {}
    async logout() {}
    close() {}
    async getMailboxLock() { return { release() {} }; }
    async search() { return [...mails.keys()]; }
    async fetchAll() { return [...mails].map(([uid, source]) => ({ uid, size: source.length })); }
    async fetchOne(uid: string) { return { uid: Number(uid), source: Buffer.from(mails.get(Number(uid))!) }; }
  },
}));

const { pollYahooInbox } = await import('../../../channels/mail/yahoo/client.js');

const mail = (headers: string[]) => [...headers, 'To: team@yahoo.test', 'Subject: Contact', 'Message-ID: <m@site.test>', '', 'hi', ''].join('\r\n');

describe('Yahoo: Reply-To', () => {
  it('is read as addresses, and empty when the mail names none', async () => {
    mails.set(1, mail(['From: Form <forms@site.test>', 'Reply-To: "Lee, Sara" <sara@example.test>']));
    mails.set(2, mail(['From: ali@example.test']));
    const { messages } = await pollYahooInbox('team@yahoo.test', 'token');
    expect(messages.map((m) => [m.fromAddress, m.replyToAddresses])).toEqual([
      ['forms@site.test', ['sara@example.test']],
      ['ali@example.test', []],
    ]);
  });

  it('is posted to Core with the message', () => {
    const worker = readFileSync(resolve(process.cwd(), 'worker/channels/index.ts'), 'utf8');
    expect(worker).toMatch(/from_address: msg\.fromAddress[^}]*reply_to_addresses: msg\.replyToAddresses/);
  });
});
