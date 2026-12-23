import { stripInvisible } from '../../shared/latinKeyboard';

export { stripInvisible };

/**
 * iOS keyboards silently insert invisible bidi/zero-width marks, non-breaking
 * spaces and Persian digits. They are never part of a real credential but they
 * do make an otherwise correct email/password mismatch on the server.
 */
const PERSIAN_DIGITS = /[\u06F0-\u06F9\u0660-\u0669]/g;

export function normalizeEmail(value: string): string {
  return stripInvisible(value)
    .replace(PERSIAN_DIGITS, (d) => String(((d.codePointAt(0) as number) & 0xf)))
    .trim()
    .toLowerCase();
}
