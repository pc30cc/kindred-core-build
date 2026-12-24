/**
 * The text of a page somebody else's server sent, in the encoding it is
 * written in. Both crawlers (the knowledge base's and the SEO audit's) read
 * their pages here.
 */
import { TextDecoder } from 'node:util';
import { attributesOf, splitPage, startTags } from '../../../../shared/markupScan.js';

const BYTE_ORDER_MARKS: Array<[encoding: string, mark: number[]]> = [
  ['utf-8', [0xef, 0xbb, 0xbf]], ['utf-16le', [0xff, 0xfe]], ['utf-16be', [0xfe, 0xff]],
];
/** As far as a browser looks for the meta tag that names the encoding. */
const META_WITHIN_BYTES = 1024;

/** `<meta charset="utf-8">`, or the charset an older `http-equiv="content-type"` names in its content. */
export function declaredCharset(metas: Iterable<Map<string, string>>): string | null {
  for (const meta of metas) {
    const older = meta.get('http-equiv')?.toLowerCase() === 'content-type' ? meta.get('content') : undefined;
    const charset = meta.get('charset') || /\bcharset\s*=\s*["']?([\w-]+)/i.exec(older ?? '')?.[1];
    if (charset) return charset.trim().toLowerCase();
  }
  return null;
}

/** The decoder of an encoding by any of its names, null when nobody knows the name. */
function decoderOf(name: string | null | undefined): TextDecoder | null {
  if (!name) return null;
  try { return new TextDecoder(name); } catch { return null; }
}

function metaDecoder(bytes: Uint8Array): TextDecoder | null {
  const start = Buffer.from(bytes.buffer, bytes.byteOffset, Math.min(bytes.byteLength, META_WITHIN_BYTES)).toString('latin1');
  const decoder = decoderOf(declaredCharset(Array.from(startTags(splitPage(start).markup, 'meta'), attributesOf)));
  // A tag that was read byte by byte is not written in UTF-16, whatever it says.
  return decoder?.encoding.startsWith('utf-16') ? null : decoder;
}

/**
 * As a browser reads it: the byte order mark names the encoding, else the
 * Content-Type, else the page's own meta tag, else it is UTF-8.
 */
export function pageText(bytes: Uint8Array, contentType: string | null | undefined): string {
  const marked = BYTE_ORDER_MARKS.find(([, mark]) => mark.every((byte, i) => bytes[i] === byte))?.[0];
  const decoder = decoderOf(marked)
    ?? decoderOf(/;\s*charset\s*=\s*["']?([^\s"';,]+)/i.exec(contentType ?? '')?.[1])
    ?? metaDecoder(bytes)
    ?? new TextDecoder();
  return decoder.decode(bytes);
}
