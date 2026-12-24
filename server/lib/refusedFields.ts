/**
 * The answer to a request whose values the platform does not take: which
 * fields, and a code for each (shared/platformFields.ts). The panel says it in
 * its own language (src/lib/refusedFields.ts); the checker's own English and
 * its JSON never leave the server through here.
 */
import type { z } from 'zod';
import { FIELD_PROBLEM_CODES, type FieldProblem, type FieldProblemCode } from '../../shared/platformFields.js';

const CODES = new Set<string>(FIELD_PROBLEM_CODES);

function problemOf(issue: z.ZodIssue): Omit<FieldProblem, 'field'> {
  // A rule of ours names its code as the message.
  if (issue.code === 'custom' && CODES.has(issue.message)) return { code: issue.message as FieldProblemCode };
  if (issue.code === 'invalid_type' && (issue.received === 'undefined' || issue.received === 'null')) return { code: 'required' };
  if (issue.code === 'invalid_string' && issue.validation === 'email') return { code: 'email' };
  if (issue.code === 'invalid_string' && issue.validation === 'url') return { code: 'web_address' };
  if (issue.code === 'too_small') {
    if (issue.type === 'string' && Number(issue.minimum) <= 1) return { code: 'required' };
    return { code: issue.type === 'number' ? 'too_small' : 'too_short', limit: Number(issue.minimum) };
  }
  if (issue.code === 'too_big') return { code: issue.type === 'number' ? 'too_big' : 'too_long', limit: Number(issue.maximum) };
  return { code: 'invalid' };
}

/** The refused fields of a zod check, each once, in the order they were found. */
export function refusedFieldsOf(error: z.ZodError): FieldProblem[] {
  const seen = new Map<string, FieldProblem>();
  for (const issue of error.issues) {
    const field = issue.path.join('.');
    if (field && !seen.has(field)) seen.set(field, { field, ...problemOf(issue) });
  }
  return [...seen.values()];
}
