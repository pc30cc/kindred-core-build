/**
 * What type a file is that a customer sent on a messenger.
 *
 * Telegram, Bale and WhatsApp name it, WhatsApp with parameters
 * ('audio/ogg; codecs=opus'). Instagram and X give an address and no type:
 * the file's first bytes say what it is.
 */

/** No type at all, by its name. */
const GENERIC_TYPE = 'application/octet-stream';

const TYPE_BY_EXTENSION: Record<string, string> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif',
  pdf: 'application/pdf', txt: 'text/plain',
  ogg: 'audio/ogg', oga: 'audio/ogg', mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav',
  mp4: 'video/mp4',
};

/** Other names phones and providers use for a type we keep. */
const TYPE_ALIASES: Record<string, string> = {
  'image/jpg': 'image/jpeg', 'image/pjpeg': 'image/jpeg', 'image/x-png': 'image/png',
  'application/x-pdf': 'application/pdf',
  'audio/mp3': 'audio/mpeg', 'audio/m4a': 'audio/mp4', 'audio/x-m4a': 'audio/mp4',
  'audio/opus': 'audio/ogg', 'application/ogg': 'audio/ogg',
  'audio/wave': 'audio/wav', 'audio/x-wav': 'audio/wav', 'audio/vnd.wave': 'audio/wav',
};

/** What the provider's own word for the file stands for, when nothing else tells. */
const TYPE_BY_KIND: Record<string, string> = {
  photo: 'image/jpeg', video: 'video/mp4', voice: 'audio/mp4', audio: 'audio/mp4',
};

/** MP4 and WebM hold a film or sound alone: what the provider calls the file tells which. */
const isSound = (kind: string) => kind === 'voice' || kind === 'audio';

function typeOfBytes(bytes: Uint8Array, kind: string): string | null {
  const text = Buffer.from(bytes.subarray(0, 12)).toString('latin1');
  if (text.startsWith('\x89PNG\r\n\x1a\n')) return 'image/png';
  if (text.startsWith('\xff\xd8\xff')) return 'image/jpeg';
  if (text.startsWith('GIF8')) return 'image/gif';
  if (text.startsWith('%PDF-')) return 'application/pdf';
  if (text.startsWith('OggS')) return 'audio/ogg';
  if (text.startsWith('RIFF')) {
    return { WEBP: 'image/webp', WAVE: 'audio/wav' }[text.slice(8)] ?? null;
  }
  if (text.startsWith('\x1a\x45\xdf\xa3')) return isSound(kind) ? 'audio/webm' : 'video/webm';
  if (text.slice(4, 8) === 'ftyp') {
    // The same container also holds HEIC and AVIF pictures, under names of their own.
    if (/^(hei|hev|mif|msf)/.test(text.slice(8))) return 'image/heic';
    if (/^avi[fs]/.test(text.slice(8))) return 'image/avif';
    return isSound(kind) || text.slice(8).startsWith('M4A') ? 'audio/mp4' : 'video/mp4';
  }
  // A page where a file should have been: an address that has expired.
  if (/^\s*<(?:!doctype|html)\b/i.test(Buffer.from(bytes.subarray(0, 64)).toString('latin1'))) return 'text/html';
  // MP3: its tag, or the first frame of MPEG layer III.
  if (text.startsWith('ID3') || (bytes[0] === 0xff && (bytes[1] & 0xe6) === 0xe2)) return 'audio/mpeg';
  return null;
}

/** The last part of a file's path, or of the path of its address (never of its query). Empty when there is none. */
export function fileNameOfPath(filePath: string | null | undefined): string {
  let path = String(filePath ?? '');
  if (/^https?:\/\//i.test(path)) {
    try {
      path = new URL(path).pathname;
    } catch {
      return '';
    }
  }
  // "a.jpg:large" is a jpg; what follows a "?" is a signature.
  return (path.split(/[?#]/)[0].split('/').pop() ?? '').replace(/(\.[a-z0-9]{1,8}):\w+$/i, '$1');
}

function typeOfName(name: string): string | undefined {
  return TYPE_BY_EXTENSION[/\.([a-z0-9]+)$/i.exec(name)?.[1].toLowerCase() ?? ''];
}

/** The declared type, else what the bytes, the name and the provider's kind say, in that order. */
export function inboundMediaType(input: {
  declared?: string | null;
  kind: string;
  fileName?: string | null;
  filePath?: string | null;
  bytes: Uint8Array;
}): string {
  const declared = String(input.declared ?? '').split(';')[0].trim().toLowerCase();
  if (declared && !declared.endsWith('/octet-stream')) return TYPE_ALIASES[declared] ?? declared;
  return typeOfBytes(input.bytes, input.kind)
    ?? typeOfName(fileNameOfPath(input.filePath))
    ?? typeOfName(input.fileName ?? '')
    ?? TYPE_BY_KIND[input.kind]
    ?? GENERIC_TYPE;
}
