/**
 * The words for a request the server refused because of a value: it answers
 * which fields and a code for each (server/lib/refusedFields.ts), the panel
 * names the field as its page does and says what is asked of it.
 */
import type { TranslationKey } from '@/i18n';
import { readableError } from './errorText';
import { FIELD_PROBLEM_CODES, type FieldProblem, type FieldProblemCode } from '../../shared/platformFields';

type Translate = (key: TranslationKey, params?: Record<string, string | number>) => string;

const KEY = 'adminPages.refusedFields';

/** What is asked of a field refused with `code`, as a sentence under it. */
export function fieldProblemText(t: Translate, { code, limit }: Pick<FieldProblem, 'code' | 'limit'>): string {
  const bounded = /^too_/.test(code);
  const known = (FIELD_PROBLEM_CODES as readonly string[]).includes(code) && (!bounded || limit !== undefined);
  return t(`${KEY}.problems.${known ? code : 'invalid'}` as TranslationKey, bounded && known ? { limit: limit! } : undefined);
}

/** The refused fields an error or an answer names (none: it was refused for another reason). */
export function refusedFieldsIn(refusal: unknown): FieldProblem[] {
  const body = (refusal as { body?: unknown } | null | undefined)?.body ?? refusal;
  const fields = (body as { fields?: unknown } | null | undefined)?.fields;
  if (!Array.isArray(fields)) return [];
  return fields
    .filter((one): one is FieldProblem => !!one && typeof one.field === 'string' && typeof one.code === 'string')
    .map(({ field, code, limit }) => ({ field, code: code as FieldProblemCode, ...(typeof limit === 'number' ? { limit } : {}) }));
}

/**
 * The refusal in words: each refused field by its name on the page (`labels`,
 * by the field the server names), and what is asked of it. Null when the
 * answer names no field.
 */
export function refusedFieldsText(refusal: unknown, t: Translate, labels: Readonly<Record<string, string>> = {}): string | null {
  const fields = refusedFieldsIn(refusal);
  if (!fields.length) return null;
  return fields.map((one) => {
    const label = labels[one.field] ?? labels[one.field.split('.').pop() as string];
    const problem = fieldProblemText(t, one);
    return label ? t(`${KEY}.named` as TranslationKey, { field: label, problem }) : problem;
  }).join('\n');
}

/**
 * What to print for a refused or failed request of a platform form: the
 * refused fields by name, else what the server said when that is a sentence,
 * else `fallback`; never a code.
 */
export function refusalText(refusal: unknown, t: Translate, fallback: string, labels?: Readonly<Record<string, string>>): string {
  const fields = refusedFieldsText(refusal, t, labels);
  if (fields) return fields;
  if ((refusal as { message?: unknown } | null | undefined)?.message === 'too_many_test_requests') return t(`${KEY}.tooManyTests` as TranslationKey);
  return readableError(refusal, fallback);
}
