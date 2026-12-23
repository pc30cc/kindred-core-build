/**
 * The name of a chat attachment (conversation_attachments.file_name), one
 * rule for the three places that store one: the widget's upload, the
 * operator's upload and a file a messenger channel delivered.
 *
 * People name files in Persian, Turkish and every other language, and the
 * thread, the download and the messenger show the name they gave. Only the
 * storage key is ASCII, and it has its own form here (the key's builder in
 * services/storage/keys.ts sanitizes it again). A route that sends the name
 * in a header encodes it (server/utils/contentDisposition.ts).
 */

/** What a file is called when its name has no extension of its own. */
const EXTENSION_BY_MIME: Record<string, string> = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif',
  'application/pdf': 'pdf', 'text/plain': 'txt',
  'audio/webm': 'webm', 'audio/ogg': 'ogg', 'audio/mp4': 'm4a', 'audio/mpeg': 'mp3', 'audio/wav': 'wav',
  'video/mp4': 'mp4',
};

const MAX_NAME_LENGTH = 80;

/** 'report.final.pdf' → ['report.final', '.pdf']. A number after the last dot ('v1.2') is part of the name. */
function splitExtension(name: string): [stem: string, extension: string] {
  const match = /\.(?=[a-z0-9]*[a-z])[a-z0-9]{1,8}$/i.exec(name);
  return match ? [name.slice(0, match.index), match[0]] : [name, ''];
}

function build(stem: string, extension: string, mime: string): string {
  const ext = extension || `.${EXTENSION_BY_MIME[mime] || 'bin'}`;
  // By character, so a letter outside the basic plane is never halved.
  return `${[...stem].slice(0, MAX_NAME_LENGTH - ext.length).join('').trimEnd() || 'file'}${ext}`;
}

/**
 * A name as it was given, without what no file name may hold (a path, quotes
 * and the other characters Windows refuses, control characters) and without
 * the invisible marks that change the direction a name is read in. The
 * zero-width joiners stay: Persian spells with them.
 */
export function cleanFileName(name: unknown): string {
  return String(name ?? '')
    .normalize('NFC')
    .replace(/[\t\r\n\u2028\u2029]+/g, ' ')
    .replace(/(?![\u200c\u200d])[\p{Cc}\p{Cf}\p{Cs}]/gu, '')
    .replace(/["<>:|?*\\/]+/g, '_')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The name people see: always with an extension, which the length limit never cuts. */
export function attachmentDisplayName(name: unknown, mime: string): string {
  const [stem, extension] = splitExtension(cleanFileName(name));
  return build(stem.replace(/^[._\s]+|[._\s]+$/g, ''), extension, mime);
}

/** The same name in the ASCII a storage key is made of ('گزارش.pdf' → 'file.pdf'). */
export function attachmentKeyName(name: unknown, mime: string): string {
  const [stem, extension] = splitExtension(attachmentDisplayName(name, mime));
  return build(stem.replace(/[^\w.-]+/g, '_').replace(/_+/g, '_').replace(/^[._]+|[._]+$/g, ''), extension, mime);
}
