import { toLatinDigits } from '@/lib/persian-digits';

/**
 * A minimum confidence as typed: Persian and Arabic digits count, and so do
 * the decimal marks of the panel's languages. Null when the field is empty
 * (no minimum), `undefined` when it is not a number from 0 to 1.
 */
export function parseMinConfidence(raw: string): number | null | undefined {
  const text = toLatinDigits(raw).trim().replace(/[,\u060C\u066B/]/, '.');
  if (!text) return null;
  if (!/^(\d+\.?\d*|\.\d+)$/.test(text)) return undefined;
  const value = Number(text);
  return value <= 1 ? value : undefined;
}
