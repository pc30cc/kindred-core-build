import type { EmailMessageView } from '@/lib/emailInbox-api';

// Stored addresses can be a raw header value ("Facebook <x@facebookmail.com>",
// quoted names included), so split out a display name before rendering.
export function parseAddress(raw: string): { name: string; email: string } {
  const value = (raw || '').trim();
  const at = value.endsWith('>') ? value.lastIndexOf('<') : -1;
  const email = at >= 0 ? value.slice(at + 1, -1).trim() : '';
  if (email) {
    const name = value.slice(0, at).trim().replace(/^"([^]*)"$/, '$1').replace(/\\(["\\])/g, '$1').trim();
    return { name: name || email.split('@')[0], email };
  }
  return { name: value.split('@')[0] || value, email: value };
}

/** A Reply-To can hold anything a form was given: only what a mail can be sent to counts. */
const SENDABLE = /^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;.]+$/;

/**
 * Whom a reply in this thread goes to: the last person who wrote, at the
 * address their mail asks to be answered at (Reply-To) or else the one it came
 * from; in a thread nobody answered, whom our last mail was to. Never the
 * connected mailbox itself (`account`), which a contact form may write from.
 */
export function replyRecipients(
  messages: EmailMessageView[],
  participants: Array<{ email: string }>,
  account: string,
): string[] {
  const others = (list: Array<{ email: string }>): string[] => {
    const seen = new Set([account.trim().toLowerCase()]);
    return list
      .map((a) => parseAddress(a.email).email)
      .filter((email) => {
        const key = email.toLowerCase();
        if (!SENDABLE.test(email) || seen.has(key)) return false;
        seen.add(key);
        return true;
      });
  };

  const newestFirst = [...messages].reverse();
  for (const m of newestFirst.filter((x) => x.direction === 'inbound')) {
    const asked = others(m.replyToAddresses ?? []);
    if (asked.length) return asked;
    const sender = others([{ email: m.fromAddress }]);
    if (sender.length) return sender;
  }
  for (const m of newestFirst.filter((x) => x.direction === 'outbound')) {
    const to = others(m.toAddresses);
    if (to.length) return to;
  }
  return others(participants).slice(0, 1);
}
