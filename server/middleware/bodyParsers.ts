/**
 * The JSON body parser for every route that has no raw-body parser of its own
 * (server/index.ts mounts it after the webhook routes, the IP block, the abuse
 * check and middleware/bodyGate.ts).
 *
 * ── Size limits ─────────────────────────────────────────────────────────────
 *
 * JSON.parse runs on the process's only event loop, so a body's size is time
 * every other request waits. What a request may send follows from who it is:
 *
 * - Nobody in particular: 64 KB, on every path. The largest real bodies are a
 *   5,000-character chat message plus contact fields (/api/widget/message,
 *   /offline-messages, ~20 KB as UTF-8) and the page-journey telemetry
 *   (/smart/event, /nudge/evaluate, a few KB). The visitor-facing and
 *   pre-sign-in prefixes (PUBLIC_JSON_PREFIXES) are never more than this,
 *   whoever asks.
 * - A caller bodyGate.ts has identified (`allowLargeJsonBody`): 50 MB. That is
 *   a valid session on the signed-in API (several panel uploads are base64
 *   JSON of up to tens of MB: conversation attachments, AI knowledge files,
 *   bot logs, storage) and the internal secret on /internal/channels.
 *   A signed-in body that large is a file, i.e. one long string: what lies
 *   outside its strings is bounded (JSON_STRUCTURE_LIMIT), which bounds the
 *   parse too (`refuseOversizedStructure`).
 * - Provider webhooks parsed here (`/webhooks`, Gmail's Pub/Sub push, a few
 *   hundred bytes) get 1 MB, with inflation kept: it is a third party's body.
 *   Its data is one string too: 64 KB at most lies outside its strings.
 * - The widget's attachment upload (POST /api/widget/attachments/:id/upload,
 *   base64 JSON) is not parsed here at all: its route reads the body once the
 *   widget token, the upload limit and the reserved file are checked, up to
 *   that file's declared size (routes/widgetAttachments.ts).
 * - OWN_BODY_PATHS read their own body too, once they know who asks: the
 *   routes that take a file's raw bytes, whatever its Content-Type says, and
 *   the Super Admin's restore of a JSON backup, which is rows, not a file.
 *
 * Inflation is OFF everywhere but the provider webhooks: body-parser counts
 * `limit` on the INFLATED bytes, and no browser, app, plugin or worker of ours
 * compresses a request body; a compressed one gets a clean 415.
 *
 * A file attached to a mail being written (POST /api/email-inbox/:ws/attachments)
 * is sent as the request body itself, under its own type: the route reads it
 * with a raw parser of its own (25 MB), so a `.json` file is left for it.
 *
 * A body over its limit is refused by body-parser with a 413 (Content-Length
 * checked before reading; a chunked body stops at the limit), which the
 * error handler in server/index.ts answers as JSON, before any handler runs.
 *
 * ── text/plain JSON ─────────────────────────────────────────────────────────
 *
 * Three widget calls are the exception to "application/json only": the loader
 * sends their JSON with NO Content-Type, so the browser labels it text/plain
 * and the cross-origin request stays CORS-simple — no OPTIONS preflight, one
 * round trip less on a visitor's page view:
 *
 *   POST /api/widget/boot, /bootstrap       (16 KB; a body is ~150 bytes)
 *   POST /api/widget/track                  (64 KB; page URL, title, referrer)
 *   POST /api/realtime/visitor-presence     (64 KB)
 *
 * On those paths a text/plain body is parsed as JSON here, BEFORE
 * widgetCorsMiddleware, which reads body.workspace_id (and, on the last two,
 * the `widget_token` field that replaces the X-Widget-Token header — see
 * readWidgetToken in services/widget/security.ts). application/json keeps the
 * normal parser and its limit. Nothing about trust changes: the preflight
 * never authorized anything (widgetCors answers every OPTIONS with 204), and
 * the Origin and token checks run on the actual request either way.
 */
import express, { type Request, type RequestHandler, type Response } from 'express';
import { PUBLIC_WIDGET_REALTIME_ROUTES } from '../lib/routePrefix.js';

/** Express routes case-insensitively; so does this. */
const BOOTSTRAP_PATH = /^\/api\/widget\/boot(?:strap)?\/?$/i;
const TOKEN_BODY_PATH = /^\/api\/(?:widget\/track|realtime\/visitor-presence)\/?$/i;
const EMAIL_ATTACHMENT_FILE_PATH = /^\/api\/email-inbox\/[^/]+\/attachments\/?$/i;
const WIDGET_ATTACHMENT_UPLOAD_PATH = /^\/api\/widget\/attachments\/[^/]+\/upload\/?$/i;
/**
 * Routes with a parser of their own: express.raw(), where a .json file is
 * bytes and not a body to parse, and the restore (routes/adminDatabase.ts).
 */
const OWN_BODY_PATHS = [
  /^\/api\/email-inbox\/[^/]+\/attachments\/?$/i,
  /^\/internal\/channels\/(?:media-ingest|(?:gmail|yahoo)\/attachment-ingest)\/?$/i,
  /^\/api\/admin\/database\/restore\/?$/i,
];

export const WIDGET_BOOTSTRAP_BODY_LIMIT = '16kb';
export const WIDGET_TEXT_BODY_LIMIT = '64kb';
export const PUBLIC_JSON_BODY_LIMIT = '64kb';
export const WEBHOOK_JSON_BODY_LIMIT = '1mb';
/** For an identified caller only (`allowLargeJsonBody`). */
export const LARGE_JSON_BODY_LIMIT = '50mb';
/** PUBLIC_JSON_BODY_LIMIT in bytes, for the checks made before a body is read. */
export const PUBLIC_JSON_BODY_BYTES = 64 * 1024;
/** Bytes of a signed-in body that may lie outside its strings: brackets, commas, numbers, white space. */
export const JSON_STRUCTURE_LIMIT = 2 * 1024 * 1024;

/**
 * Prefixes reached without a session: the widget (chat, KB, commerce
 * identity), the visitors API, the call widget, and the sign-in, sign-up,
 * phone check and unsubscribe routes.
 */
export const PUBLIC_JSON_PREFIXES = [
  '/api/widget',
  '/api/visitors',
  '/api/call-widget',
  '/api/auth',
  '/api/auth-email',
  '/api/phone-verification',
  '/api/notifications/email/unsubscribe',
  '/api/platform/public',
] as const;

/** Third-party webhooks parsed by this parser (not by a raw parser of their own). */
export const WEBHOOK_JSON_PREFIXES = ['/webhooks'] as const;

/** Server to server, behind CORE_INTERNAL_SECRET. */
export const INTERNAL_JSON_PREFIXES = ['/internal/channels'] as const;

const PUBLIC_REALTIME_PATHS = new Set<string>(PUBLIC_WIDGET_REALTIME_ROUTES.map((p) => p.toLowerCase()));

function underPrefix(path: string, prefixes: readonly string[]): boolean {
  return prefixes.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
}

/** Lower-cased, without trailing slashes (each run of them read once): how Express matches a mount. */
function normalize(path: string): string {
  const lower = path.toLowerCase();
  const trimmed = lower.replace(/(?<!\/)\/+$/, '');
  return trimmed || '/';
}

export type JsonBodyClass = 'widget-attachment-upload' | 'own' | 'public' | 'webhook' | 'internal' | 'panel';

export function jsonBodyClassOf(path: string): JsonBodyClass {
  const p = normalize(path);
  if (WIDGET_ATTACHMENT_UPLOAD_PATH.test(p)) return 'widget-attachment-upload';
  if (OWN_BODY_PATHS.some((re) => re.test(p))) return 'own';
  if (underPrefix(p, PUBLIC_JSON_PREFIXES) || PUBLIC_REALTIME_PATHS.has(p)) return 'public';
  if (underPrefix(p, WEBHOOK_JSON_PREFIXES)) return 'webhook';
  if (underPrefix(p, INTERNAL_JSON_PREFIXES)) return 'internal';
  return 'panel';
}

/**
 * Runs a body parser inside a handler, once the handler knows who asks.
 * Resolves to the parser's error (it carries a `status`), or to undefined
 * when `req.body` is there. A body that was read before is left as it is.
 */
export function readBody(parser: RequestHandler, req: Request, res: Response): Promise<(Error & { status?: number }) | undefined> {
  return new Promise((resolve) => {
    parser(req, res, (err?: unknown) => resolve(err as (Error & { status?: number }) | undefined));
  });
}

/** Symbol-keyed, so nothing a client sends can stand in for it. */
const LARGE_BODY_ALLOWED = Symbol('largeJsonBodyAllowed');

/** The caller is identified (middleware/bodyGate.ts): this request may carry a large JSON body. */
export function allowLargeJsonBody(req: Request): void {
  (req as Request & { [LARGE_BODY_ALLOWED]?: true })[LARGE_BODY_ALLOWED] = true;
}

const QUOTE = 0x22;
const BACKSLASH = 0x5c;

/**
 * How many bytes of a JSON text lie outside its strings, the quotes included
 * (an escaped quote inside one counts as well), or `limit + 1` once there are
 * more than `limit`. Strings are skipped with a native search, so a file's
 * base64 costs next to nothing to look over.
 */
export function bytesOutsideJsonStrings(buf: Buffer, limit: number): number {
  let outside = 0;
  let i = 0;
  while (i < buf.length) {
    if (++outside > limit) return outside;
    if (buf[i] !== QUOTE) { i++; continue; }
    let end = i;
    for (;;) {
      end = buf.indexOf(QUOTE, end + 1);
      if (end === -1) return outside; // never closed: JSON.parse refuses it
      if (++outside > limit) return outside;
      let slashes = 0;
      for (let k = end - 1; k > i && buf[k] === BACKSLASH; k--) slashes++;
      if (slashes % 2 === 0) break;
    }
    i = end + 1;
  }
  return outside;
}

/**
 * body-parser `verify` hook: a large body must be large because of what its
 * strings hold (a file), not because it lists millions of values, which is
 * what makes JSON.parse slow. UTF-8 only, which is all our clients send: the
 * bytes of another charset could not be read this way.
 */
export function refuseOversizedStructure(limit: number) {
  return (_req: unknown, _res: unknown, buf: Buffer, encoding: string): void => {
    if (buf.length <= limit) return;
    if (encoding !== 'utf-8') throw Object.assign(new Error('unsupported charset'), { status: 415 });
    if (bytesOutsideJsonStrings(buf, limit) > limit) {
      throw Object.assign(new Error('JSON body holds too many values'), { status: 413 });
    }
  };
}

export function isTextJsonPath(path: string): boolean {
  return BOOTSTRAP_PATH.test(path) || TOKEN_BODY_PATH.test(path);
}

export function jsonBodyParser(): RequestHandler {
  const small = express.json({ limit: PUBLIC_JSON_BODY_LIMIT, inflate: false });
  const webhook = express.json({
    limit: WEBHOOK_JSON_BODY_LIMIT,
    verify: refuseOversizedStructure(PUBLIC_JSON_BODY_BYTES),
  });
  const internal = express.json({ limit: LARGE_JSON_BODY_LIMIT, inflate: false });
  const panel = express.json({
    limit: LARGE_JSON_BODY_LIMIT,
    inflate: false,
    verify: refuseOversizedStructure(JSON_STRUCTURE_LIMIT),
  });
  const parserFor = (req: Request): RequestHandler | null => {
    const kind = jsonBodyClassOf(req.path);
    if (kind === 'widget-attachment-upload' || kind === 'own') return null;
    if (kind === 'webhook') return webhook;
    if (kind === 'public' || !(req as Request & { [LARGE_BODY_ALLOWED]?: true })[LARGE_BODY_ALLOWED]) return small;
    return kind === 'internal' ? internal : panel;
  };
  const widgetBootstrap = express.json({
    limit: WIDGET_BOOTSTRAP_BODY_LIMIT,
    inflate: false,
    type: ['application/json', 'text/plain'],
  });
  // text/plain only: an application/json body on these paths keeps the
  // public parser (body-parser skips a body that is already parsed).
  const widgetText = express.json({ limit: WIDGET_TEXT_BODY_LIMIT, inflate: false, type: 'text/plain' });
  return (req, res, next) => {
    if (EMAIL_ATTACHMENT_FILE_PATH.test(req.path)) return next();
    if (BOOTSTRAP_PATH.test(req.path)) return widgetBootstrap(req, res, next);
    if (TOKEN_BODY_PATH.test(req.path)) {
      return widgetText(req, res, (err?: unknown) => (err ? next(err) : small(req, res, next)));
    }
    const json = parserFor(req);
    return json ? json(req, res, next) : next();
  };
}
