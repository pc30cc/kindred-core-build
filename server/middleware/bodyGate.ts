/**
 * Who a request is, before a sizeable JSON body of it is read. server/index.ts
 * mounts this right in front of the JSON parser (middleware/bodyParsers.ts),
 * behind the IP block and the abuse check.
 *
 * Most requests never get here: a body of up to 16 KB is about as cheap to
 * parse as the request itself, and goes straight on. Past that:
 *
 *   - the signed-in API: the session (cookie or Bearer, the same check
 *     `requireUser` makes) is validated first, and only then may the body be
 *     large (`allowLargeJsonBody`). Without a valid one the parser keeps its
 *     64 KB limit; a body declared larger than that is answered as the route
 *     would have answered it, 401, without being read. A session that could
 *     not be read is a 503, never a 401: the apps drop their session on a 401.
 *   - /internal/channels: the internal secret, checked by the same guard the
 *     router uses.
 *   - everything nobody signed: counted per client address
 *     (`anonymousBodyRateLimiter`), then the parser's limit, 64 KB (a
 *     provider's webhook is a few hundred bytes and never gets here).
 *
 * It decides only how much may be read. Every route still authenticates and
 * authorizes its caller itself.
 */
import type { Request, RequestHandler } from 'express';
import type { ServerConfig } from '../config.js';
import { requireInternalService } from '../lib/internalAuth.js';
import { readSessionToken } from '../lib/sessionTransport.js';
import { validateSessionToken } from '../services/auth/sessions.js';
import { allowLargeJsonBody, jsonBodyClassOf, PUBLIC_JSON_BODY_BYTES } from './bodyParsers.js';
import { anonymousBodyRateLimiter } from './security.js';

/** Bodies up to this size are read without asking who sent them. */
export const UNCHECKED_BODY_BYTES = 16 * 1024;

/** The size a request declares: 0 without a body, Infinity when it names none (chunked). */
function declaredBytes(req: Request): number {
  if (req.headers['transfer-encoding'] !== undefined) return Number.POSITIVE_INFINITY;
  const n = Number(req.headers['content-length']);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

export function jsonBodyGate(): RequestHandler {
  return async (req, res, next) => {
    const bytes = declaredBytes(req);
    if (bytes <= UNCHECKED_BODY_BYTES) return next();

    const kind = jsonBodyClassOf(req.path);
    // Read by their own route, once it knows who asks.
    if (kind === 'widget-attachment-upload' || kind === 'raw') return next();
    if (kind === 'public' || kind === 'webhook') return anonymousBodyRateLimiter(req, res, next);

    if (kind === 'internal') {
      if (!requireInternalService(req, res)) return;
      allowLargeJsonBody(req);
      return next();
    }

    // The parser reads JSON only; any other body is its route's to read.
    if (!req.is('application/json')) return next();

    const { token } = readSessionToken(req);
    if (token) {
      const config = (req as Request & { serverConfig?: ServerConfig }).serverConfig as ServerConfig;
      let session: Awaited<ReturnType<typeof validateSessionToken>>;
      try {
        session = await validateSessionToken(config, token, { throwOnReadError: true });
      } catch (err) {
        console.error('[body-gate] session check failed:', err instanceof Error ? err.message : err);
        res.status(503).json({ error: 'Service temporarily unavailable' });
        return;
      }
      if (session) {
        allowLargeJsonBody(req);
        return next();
      }
    }
    if (Number.isFinite(bytes) && bytes > PUBLIC_JSON_BODY_BYTES) {
      res.status(401).json({ error: 'Not authenticated' });
      return;
    }
    return anonymousBodyRateLimiter(req, res, next);
  };
}
