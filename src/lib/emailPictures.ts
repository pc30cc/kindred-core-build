/**
 * The pictures inside a mail: `<img src="cid:...">` names one of the mail's
 * own files by its Content-ID. The reader's frame has no origin of its own
 * (EmailInboxPage), so it can neither sign in to our API nor open a page's
 * blob: URL. The panel reads those files with the member's session, from the
 * attachment route the server already gives, and writes them into the mail as
 * data: URLs. Nothing is read from anywhere else.
 */
import type { EmailAttachmentView, EmailMessageView } from '@/lib/emailInbox-api';

/** Attachment id -> its picture as a data: URL. */
export type MailPictures = ReadonlyMap<string, string>;

const NONE: MailPictures = new Map();

/** Larger ones stay as files under the mail. */
const MAX_PICTURE_BYTES = 10 * 1024 * 1024;
const AT_ONCE = 4;

/** `<Logo@x>`, `cid:Logo%40x` and `logo@x` are one id. */
function contentIdKey(raw: string): string {
  let id = raw.trim().replace(/^cid:/i, '');
  try { id = decodeURIComponent(id); } catch { /* as written */ }
  return id.replace(/^<|>$/g, '').toLowerCase();
}

const isPicture = (type: string | null | undefined) => /^image\/[\w.+-]+$/i.test(type ?? '');

function attachmentOf(message: EmailMessageView, src: string): EmailAttachmentView | undefined {
  const key = contentIdKey(src);
  return message.attachments.find((a) => !!a.contentId && contentIdKey(a.contentId) === key);
}

/** Puts the mail's own pictures in their places, in its already sanitized body. */
export function placeMailPictures(body: ParentNode, message: EmailMessageView, pictures: MailPictures): void {
  for (const img of Array.from(body.querySelectorAll('img[src]'))) {
    const src = img.getAttribute('src') ?? '';
    if (!/^\s*cid:/i.test(src)) continue;
    const picture = pictures.get(attachmentOf(message, src)?.id ?? '');
    if (picture) img.setAttribute('src', picture);
  }
}

/** The files a mail shows inside its text. */
function picturesOf(message: EmailMessageView): EmailAttachmentView[] {
  if (!message.htmlBody || !/cid:/i.test(message.htmlBody)) return [];
  const doc = new DOMParser().parseFromString(message.htmlBody, 'text/html');
  const found = new Set<EmailAttachmentView>();
  for (const img of Array.from(doc.querySelectorAll('img[src]'))) {
    const src = img.getAttribute('src') ?? '';
    const file = /^\s*cid:/i.test(src) ? attachmentOf(message, src) : undefined;
    if (file?.downloadPath && !file.missing && isPicture(file.contentType) && (file.sizeBytes ?? 0) <= MAX_PICTURE_BYTES) found.add(file);
  }
  return [...found];
}

function toDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

/**
 * Reads what `messages` show inside their text, `hrefOf` naming each file's
 * address. One that cannot be read is left out: its place stays empty and the
 * file is still under the mail. What is `known` is not read again.
 */
export async function readMailPictures(
  messages: EmailMessageView[],
  hrefOf: (file: EmailAttachmentView) => string,
  signal: AbortSignal,
  known: MailPictures = NONE,
): Promise<MailPictures> {
  const waiting = messages.flatMap(picturesOf).filter((file) => !known.has(file.id));
  if (!waiting.length) return NONE;
  const pictures = new Map<string, string>();
  const read = async () => {
    for (let file = waiting.shift(); file && !signal.aborted; file = waiting.shift()) {
      try {
        const response = await fetch(hrefOf(file), { credentials: 'include', signal });
        if (!response.ok) continue;
        const blob = await response.blob();
        if (blob.size <= MAX_PICTURE_BYTES) pictures.set(file.id, await toDataUrl(new Blob([blob], { type: file.contentType ?? '' })));
      } catch { /* left out */ }
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, read));
  return pictures;
}
