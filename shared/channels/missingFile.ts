/**
 * A customer's file that did not come: which one, and why, in the few kinds
 * an operator can act on.
 *
 * Every file of a channel message has an entry in the message's
 * `metadata.attachments` (server/services/channels/telegram/mediaIngest.ts).
 * One that was refused, or could not be fetched, stays there as `failed` with
 * a code of its own. The operators' API gives those files beside
 * `attachments` (`missing_files`), and every screen words the reason, never
 * the code. The words are the dashboard's (`inbox.missingFile.*`); the server
 * writes the same sentence for the apps that draw no card
 * (services/operatorSystemText.ts).
 */
export type ChannelFileKind = 'image' | 'audio' | 'video' | 'file';
export type MissingFileReason = 'kind' | 'size' | 'storage' | 'fetch';

export type MissingFile = {
  /** Null when the messenger gave none: the file is named by its kind. */
  name: string | null;
  kind: ChannelFileKind;
  reason: MissingFileReason;
  /** With `size`, when it is known: the largest file taken, in MB. */
  limit_mb: number | null;
};

/** What a channel calls a file (Telegram, Bale, WhatsApp…), as one of four kinds. */
const CHANNEL_KINDS: Record<string, ChannelFileKind> = {
  photo: 'image', image: 'image', sticker: 'image',
  voice: 'audio', audio: 'audio',
  video: 'video', video_note: 'video', animation: 'video',
};

export function channelFileKind(kind: unknown, mimeType: unknown): ChannelFileKind {
  const known = CHANNEL_KINDS[String(kind ?? '')];
  if (known) return known;
  const type = String(mimeType ?? '').toLowerCase().split('/')[0];
  return type === 'image' || type === 'audio' || type === 'video' ? type : 'file';
}

/** Telegram's Bot API hands over files up to this size. */
const TELEGRAM_MAX_MB = 20;

function reasonOf(error: unknown): MissingFileReason {
  const code = String(error ?? '');
  if (/^mime_type_not_allowed/.test(code)) return 'kind';
  if (/too_large|too big|exceeds allowed size/i.test(code)) return 'size';
  if (/storage_mb/.test(code)) return 'storage';
  return 'fetch';
}

type Entry = { status?: unknown; kind?: unknown; mimeType?: unknown; fileName?: unknown; error?: unknown; limitMb?: unknown };

/** The entries of a channel message's files; none for any other message. */
export function channelFileEntries(metadata: unknown): Entry[] {
  const list = (metadata as { attachments?: unknown } | null | undefined)?.attachments;
  return Array.isArray(list) ? list.filter((entry): entry is Entry => !!entry && typeof entry === 'object') : [];
}

/** The files of the message that did not come, in its order. One still on its way is not among them. */
export function missingFiles(metadata: unknown): MissingFile[] {
  return channelFileEntries(metadata).filter((entry) => entry.status === 'failed').map((entry) => {
    const reason = reasonOf(entry.error);
    const limit = Number(entry.limitMb)
      || (/too big/i.test(String(entry.error)) && (metadata as { channel?: unknown }).channel === 'telegram' ? TELEGRAM_MAX_MB : 0);
    return {
      name: String(entry.fileName ?? '').trim() || null,
      kind: channelFileKind(entry.kind, entry.mimeType),
      reason,
      limit_mb: reason === 'size' && limit > 0 ? limit : null,
    };
  });
}

/** `reason` of the `conversation_updated` event once a message's files came, or did not. */
export const CHANNEL_FILES_SETTLED = 'channel_files_settled';

type Translate = (key: string) => string;

const fill = (text: string, values: Record<string, string>): string =>
  text.replace(/\{(\w+)\}/g, (match, name: string) => values[name] ?? match);

/** The file's own name, else its kind ("Photo"). */
export function missingFileName(file: MissingFile, t: Translate): string {
  return file.name ?? t(`inbox.missingFile.${file.kind}`);
}

/** Why it is not there. `locale` writes the limit in the reader's digits. */
function missingFileReason(file: MissingFile, t: Translate, locale: string): string {
  if (file.reason !== 'size') return t(`inbox.missingFile.reason_${file.reason}`);
  return file.limit_mb === null
    ? t('inbox.missingFile.reason_size')
    : fill(t('inbox.missingFile.reason_sizeLimit'), { limit: new Intl.NumberFormat(locale).format(file.limit_mb) });
}

/** The line under the name on the file's own card. */
export function missingFileLine(file: MissingFile, t: Translate, locale: string): string {
  return fill(t('inbox.missingFile.card'), { reason: missingFileReason(file, t, locale) });
}

/** One sentence per file, for a list's row and for an app that shows text only. */
export function missingFilesText(files: readonly MissingFile[], t: Translate, locale: string): string {
  return files.map((file) => fill(t(`inbox.missingFile.${file.name ? 'named' : 'unnamed'}`), {
    name: missingFileName(file, t),
    reason: missingFileReason(file, t, locale),
  })).join('\n');
}
