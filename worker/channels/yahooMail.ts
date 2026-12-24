/**
 * What the Yahoo poll (worker/channels/index.ts, `yahoo_poll_inbox`) keeps
 * about a mail it could not store yet, and how it names a mail's files.
 *
 * A mail that Core cannot take for a passing reason holds the folder's
 * checkpoint back, and the next poll reads it again. How often each was tried
 * travels with the checkpoint in the job, so a restart does not start over.
 * After YAHOO_MAIL_MAX_TRIES polls (about a quarter of an hour) the mail is
 * passed, and a row in its place says that it is missing.
 */
import type { YahooAttachmentRef } from '../../channels/mail/yahoo/client.js';
import { cleanFileName } from '../../server/services/attachmentFileName.js';

export const YAHOO_MAIL_MAX_TRIES = 12;

/** One mail that holds a checkpoint back, under the numbering (UIDVALIDITY) its UID belongs to. */
export interface HeldMail {
  uid: number;
  uid_validity: number | null;
  tries: number;
}

/** The held mails a job carries; a job from before they were kept has none. */
export function heldMails(value: unknown): HeldMail[] {
  if (!Array.isArray(value)) return [];
  return (value as Array<Partial<HeldMail> | null>).flatMap((entry) =>
    entry && Number.isInteger(entry.uid) && Number.isInteger(entry.tries)
      ? [{ uid: entry.uid!, uid_validity: entry.uid_validity ?? null, tries: entry.tries! }]
      : []);
}

const NAME_LENGTH = 150;
const cut = (name: string, length: number) => [...name].slice(0, length).join('').trim();

/**
 * A mail's files, each under a name of its own: Core keeps a file once per
 * message, name and content id, and a mail may carry two of one name.
 */
export function withDistinctNames(attachments: YahooAttachmentRef[]): YahooAttachmentRef[] {
  const taken = new Set<string>();
  return attachments.map((att) => {
    const name = cut(cleanFileName(att.filename), NAME_LENGTH) || 'attachment';
    const contentId = att.contentId ? att.contentId.slice(0, 500) : null;
    const key = (filename: string) => JSON.stringify([filename, contentId]);
    const [, stem, extension] = /^(.*?)(\.[^.]{1,10})?$/s.exec(name)!;
    let filename = name;
    for (let n = 2; taken.has(key(filename)); n++) {
      const ending = ` (${n})${extension ?? ''}`;
      filename = cut(stem, NAME_LENGTH - ending.length) + ending;
    }
    taken.add(key(filename));
    return { ...att, filename, contentId };
  });
}
