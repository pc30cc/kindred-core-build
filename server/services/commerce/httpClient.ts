/**
 * SSRF-guarded, bounded HTTP client for the Commerce Gateway's calls to a
 * merchant's WooCommerce plugin origin. Reuses shared/net/hostGuard.ts
 * unmodified — the Commerce Gateway is exactly the kind of "customer-
 * controlled store URL" boundary that module was built for.
 */
import { checkOutboundUrl } from '../../../shared/net/hostGuard.js';
import { CommerceError } from '../../../shared/commerce/types.js';
import { StoreAnswerError } from './storeAnswer.js';

const CONNECT_TIMEOUT_MS = 4_000;
const TOTAL_TIMEOUT_MS = 8_000;
const MAX_RESPONSE_BYTES = 512 * 1024;
/** The ceilings of a `bulk` request. */
const BULK_TIMEOUT_MS = 30_000;
const BULK_MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const MAX_RETRIES = 1; // idempotent GET-shaped reads only
const RETRY_PAUSE_MS = 250;

export interface CommerceHttpRequest {
  url: string;
  method: 'GET' | 'POST';
  /** A function is called for every attempt: a retry needs a nonce of its own, for a store refuses one it has seen. */
  headers: Record<string, string> | (() => Record<string, string>);
  body?: string;
  /** Only GET-shaped reads may be retried — never a mutating call. */
  retryable?: boolean;
  /**
   * Wall-clock budget of the call, a second try included. Without it each try
   * has TOTAL_TIMEOUT_MS; a caller working inside a turn deadline (every
   * connector) passes what is left of it, so one slow origin can never outlive
   * the turn.
   */
  timeoutMs?: number;
  /** Response size cap. Defaults to MAX_RESPONSE_BYTES. */
  maxResponseBytes?: number;
  /**
   * A read of the background sync, which nobody waits for: a page of the
   * catalogue export carries fifty products with all their variants, more than
   * the answer to a visitor's question may bring or take. Raises both limits
   * to the BULK_* ceilings; without it no caller can pass the ordinary ones.
   */
  bulk?: boolean;
}

export interface CommerceHttpResponse {
  status: number;
  json: unknown;
  /** Bytes actually received — measured, for the resource report. */
  bytes?: number;
}

async function fetchOnce(req: CommerceHttpRequest): Promise<CommerceHttpResponse> {
  const check = await checkOutboundUrl(req.url);
  // `=== false` (not `!check.ok`) — with this repo's strictNullChecks:false,
  // negating a boolean discriminant does not narrow the union and `.reason`
  // would fail to type-check on the `{ ok: false; reason }` branch.
  if (check.ok === false) {
    // A name that no longer resolves is a site that is gone, not one whose answer cannot be read.
    throw new CommerceError(check.reason === 'dns_failure' ? 'commerce_live_unavailable' : 'commerce_invalid_response', `blocked outbound url: ${check.reason}`);
  }

  const controller = new AbortController();
  const timeoutCeiling = req.bulk ? BULK_TIMEOUT_MS : TOTAL_TIMEOUT_MS;
  const bytesCeiling = req.bulk ? BULK_MAX_RESPONSE_BYTES : MAX_RESPONSE_BYTES;
  const timeoutMs = Math.max(1, Math.min(req.timeoutMs ?? timeoutCeiling, timeoutCeiling));
  const maxBytes = Math.max(1, Math.min(req.maxResponseBytes ?? bytesCeiling, bytesCeiling));
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(req.url, {
      method: req.method,
      headers: typeof req.headers === 'function' ? req.headers() : req.headers,
      body: req.body,
      redirect: 'manual', // a redirect is never followed — see SECURITY.md
      signal: controller.signal,
    });

    if (res.status >= 300 && res.status < 400) {
      throw new StoreAnswerError('commerce_invalid_response', res.status, null, 'unexpected redirect from plugin origin');
    }

    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) {
      // The web server's own page, not our plugin: an error or maintenance page is a site that is down.
      throw new StoreAnswerError(res.status >= 500 ? 'commerce_live_unavailable' : 'commerce_invalid_response', res.status, null, `unexpected content-type: ${contentType}`);
    }

    const reader = res.body?.getReader();
    let received = 0;
    const chunks: Uint8Array[] = [];
    if (reader) {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        received += value.byteLength;
        if (received > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new CommerceError('commerce_invalid_response', 'response exceeded size limit');
        }
        chunks.push(value);
      }
    }
    const text = Buffer.concat(chunks.map((c) => Buffer.from(c))).toString('utf8');

    let json: unknown;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      throw new StoreAnswerError('commerce_invalid_response', res.status, null, 'invalid JSON from plugin origin');
    }

    return { status: res.status, json, bytes: received };
  } catch (err) {
    if (err instanceof CommerceError) throw err;
    if ((err as { name?: unknown } | null)?.name === 'AbortError') throw new CommerceError('commerce_timeout', 'plugin request timed out');
    throw new CommerceError('commerce_live_unavailable', err instanceof Error ? err.message : String(err));
  } finally {
    clearTimeout(timer);
  }
}

export async function commerceHttpRequest(req: CommerceHttpRequest): Promise<CommerceHttpResponse> {
  // Retries stay GET-only here. The WHMCS connector implements its own single,
  // deadline-bounded retry for its idempotent signed POST reads, because a
  // retried POST must carry a FRESH nonce and signature, which only it can mint.
  const attempts = req.retryable && req.method === 'GET' ? MAX_RETRIES + 1 : 1;
  const deadline = req.timeoutMs === undefined ? Infinity : Date.now() + req.timeoutMs;
  let lastErr: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fetchOnce(i === 0 ? req : { ...req, timeoutMs: deadline - Date.now() });
    } catch (err) {
      lastErr = err;
      // Only retry a genuinely retryable transport failure, never an answer,
      // whatever it was: a 4xx-shaped application error or an error page.
      const timeLeft = deadline - Date.now() > RETRY_PAUSE_MS;
      if (i < attempts - 1 && timeLeft && err instanceof CommerceError && !(err instanceof StoreAnswerError) && err.code === 'commerce_live_unavailable') {
        await new Promise((r) => setTimeout(r, RETRY_PAUSE_MS));
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

export { CONNECT_TIMEOUT_MS };
