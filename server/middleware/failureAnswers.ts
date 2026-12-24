/**
 * What a failed request answers: a code, never the reason's own text.
 *
 * A route that fails with a 5xx often names its reason (`error.message`): a
 * database or library text that helps nobody in front of a screen, and that
 * no client can translate. The reason belongs in the server's log. Mounted
 * once, in front of the routes (server/index.ts), this looks at the JSON body
 * of every answer of 500 and above as it is sent:
 *
 *   - a text field that is a code ("plan_status_unavailable") stays,
 *   - any other text goes to the log, `error` becomes 'internal_error' and
 *     the rest of the texts are left out,
 *   - every other field (codes, booleans, retry hints, nested objects) stays.
 *
 * An answer below 500 is a refusal, which its route words itself; streams,
 * files and successful answers do not pass through here.
 *
 * Texts that stay: the Super Admin's (under /api/admin, and every route that
 * asked for the platform admin: `requirePlatformAdmin` marks its request),
 * because there the reason is what one reads, and the server-to-server ones
 * (health probes, the host's backup agent). /internal/channels is not under
 * /api, where this is mounted.
 */
import type { Request, Response, RequestHandler } from 'express';
import { ZodError } from 'zod';
import { errorMessage } from '../lib/errorMessage.js';
import { matchesRoutePrefix } from '../lib/routePrefix.js';
import { redactSecrets } from '../lib/redactSecrets.js';

/** A code: one word a client can look up, never a sentence. */
const CODE = /^[A-Za-z0-9_.:-]{1,80}$/;

/** Whether `text` is a code a route or a database function answered on purpose. */
export function isErrorCode(text: unknown): text is string {
  return typeof text === 'string' && CODE.test(text);
}

/** The fields an answer explains itself in. */
const TEXT_FIELDS = ['error', 'message', 'detail', 'details', 'hint', 'reason', 'error_message'];

/** Under /api: the Super Admin's surface, and what machines read. */
const TEXTS_KEPT_UNDER = ['/admin', '/health', '/backup-agent'] as const;

const PLATFORM_ADMIN = Symbol('platformAdminRequest');

/** Called once the platform admin was verified: this request's answers keep their texts. */
export function keepFailureTexts(req: object): void {
  (req as { [PLATFORM_ADMIN]?: boolean })[PLATFORM_ADMIN] = true;
}

/**
 * The body a client gets for a failed request, and the texts taken out of it
 * (null when there were none: `body` is then the one given).
 */
export function failureAnswer(body: unknown): { body: unknown; reason: string | null } {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) return { body, reason: null };
  const given = body as Record<string, unknown>;
  const texts: string[] = [];
  const kept: Record<string, unknown> = { ...given };
  for (const field of TEXT_FIELDS) {
    const value = given[field];
    if (typeof value !== 'string' || value === '' || isErrorCode(value)) continue;
    texts.push(field === 'error' ? value : `${field}: ${value}`);
    delete kept[field];
  }
  if (texts.length === 0) return { body, reason: null };
  if (typeof kept.error !== 'string' || kept.error === '') kept.error = 'internal_error';
  return { body: kept, reason: texts.join(' | ') };
}

export function failureAnswers(): RequestHandler {
  return (req: Request, res: Response, next) => {
    // Express routes case-insensitively; so does this.
    const path = req.path.toLowerCase();
    if (TEXTS_KEPT_UNDER.some((prefix) => matchesRoutePrefix(path, prefix))) return next();
    // As it was asked for (a router changes req.path on the way in), without
    // the query string, which can carry one-time tokens.
    const asked = `${req.method} ${req.baseUrl}${req.path}`;

    const send = res.json;
    res.json = function json(this: Response, body?: unknown): Response {
      if (res.statusCode < 500 || (req as { [PLATFORM_ADMIN]?: boolean })[PLATFORM_ADMIN]) return send.call(this, body);
      const answer = failureAnswer(body);
      if (answer.reason) console.error(`[api] ${asked} answered ${res.statusCode}: ${redactSecrets(answer.reason)}`);
      return send.call(this, answer.body);
    };
    next();
  };
}

/**
 * Answers a write that did not happen: a body its schema refuses is the
 * caller's (400 'invalid_request'), anything else is a failure of ours (500
 * with `code`), whose text goes to the log.
 */
export function answerWriteFailure(res: Response, error: unknown, code: string): void {
  if (error instanceof ZodError) {
    res.status(400).json({ error: 'invalid_request' });
    return;
  }
  console.error(`[api] ${code}:`, redactSecrets(errorMessage(error) ?? String(error)));
  res.status(500).json({ error: code });
}

/** A thrown refusal's code, or `fallback` when it threw a text (which goes to the log). */
export function refusalCode(error: unknown, fallback: string): string {
  const text = errorMessage(error);
  if (isErrorCode(text)) return text;
  console.error(`[api] ${fallback}:`, redactSecrets(text ?? String(error)));
  return fallback;
}
