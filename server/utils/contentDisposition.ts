/**
 * The Content-Disposition of a file a person named.
 *
 * A header value is ASCII (Node refuses anything above U+00FF in one), and
 * people name files in Persian and Turkish. The real name goes
 * percent-encoded in `filename*` (RFC 6266 / RFC 5987, what every current
 * client reads first), beside a plain ASCII `filename` for one that does not
 * know it. A name that is plain already is sent as it is, alone.
 *
 * Every route that streams a file under its stored name uses this; a name
 * the server makes itself (receipts, recordings, exports) is ASCII already.
 */
export function contentDisposition(type: 'inline' | 'attachment', fileName: string | null | undefined): string {
  // No quotes, backslashes, control characters or halves of a surrogate pair.
  const name = String(fileName ?? '').replace(/[\p{Cc}\p{Cs}"\\]/gu, '').trim() || 'file';
  const plain = name.replace(/[^\x20-\x7e]+/g, '_');
  if (plain === name) return `${type}; filename="${name}"`;

  const dot = plain.lastIndexOf('.');
  const stem = dot > 0 ? plain.slice(0, dot) : plain;
  const fallback = /[A-Za-z0-9]/.test(stem) ? plain : `file${dot > 0 ? plain.slice(dot) : ''}`;
  // encodeURIComponent leaves these four, which a filename* value may not hold.
  const encoded = encodeURIComponent(name).replace(
    /['()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `${type}; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}
