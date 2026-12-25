/**
 * A stand-in for the AI Runtime (ai-runtime/server.ts) over real HTTP, for
 * tests that translate (docs/visitor-widget/P2B.md): the backend's own client,
 * failover, prices and billing run against it, and no provider is ever called.
 *
 * It answers per model what it is told to, counts every call and keeps what
 * was sent, so a test can prove that a repeated request asked nobody. Without
 * a script it "translates" by writing the target in front of the text,
 * `[de] …`, marks included, and says the text is in the language its script
 * proves, else in German (English when German is the target).
 *
 * In the test's own process: the returned object. From another one (a browser
 * spec whose server and test run apart): `POST /__fake/script`
 * `{ model?, answers }`, `GET /__fake/calls`, `POST /__fake/reset`.
 *
 *   const ai = await startFakeAiRuntime();
 *   process.env.AI_RUNTIME_URL = ai.url;
 *   process.env.AI_RUNTIME_INTERNAL_SECRET = ai.secret;
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { AI_RUNTIME_ROUTES, AI_RUNTIME_SECRET_HEADER } from '../../shared/ai/internalRoutes.js';
import { certainLanguage } from '../../shared/translationLanguage.js';

export type FakeAnswer =
  /** The default translation, or these fields of it. */
  | { kind: 'ok'; text?: string; source_language?: string | null; delayMs?: number }
  /** The provider failed: 424 with this upstream status. */
  | { kind: 'error'; providerStatus?: number; errorClass?: string; delayMs?: number }
  /** The answer was cut at the token limit. */
  | { kind: 'cut'; delayMs?: number }
  /** Whatever the model wrote, as it is. */
  | { kind: 'raw'; answer: string; delayMs?: number };

export interface FakeCall {
  provider: string;
  model: string;
  /** What the backend sent: the instructions, the data, the limits. */
  request: { systemPrompt?: string; prompt?: string; maxTokens?: number; temperature?: number; jsonMode?: boolean };
}

export interface FakeAiRuntime {
  url: string;
  secret: string;
  calls: FakeCall[];
  /** The next answers of a model (or of every model without a script of its own); the last one stays. */
  answer(answers: FakeAnswer | FakeAnswer[], model?: string): void;
  reset(): void;
  close(): Promise<void>;
}

const EVERY_MODEL = '*';

async function bodyOf(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
}

function translated(request: FakeCall['request'], answer: { text?: string; source_language?: string | null }): string {
  const asked = JSON.parse(request.prompt ?? '{}') as { target?: string; source?: string; text?: string };
  return JSON.stringify({
    source_language: answer.source_language !== undefined ? answer.source_language : asked.source ?? certainLanguage(asked.text ?? '') ?? (asked.target === 'de' ? 'en' : 'de'),
    text: answer.text ?? `[${asked.target}] ${asked.text}`,
  });
}

export async function startFakeAiRuntime(opts: { port?: number; secret?: string } = {}): Promise<FakeAiRuntime> {
  const secret = opts.secret ?? 'fake-ai-runtime-secret-for-tests-only-0123456789';
  const calls: FakeCall[] = [];
  const scripts = new Map<string, FakeAnswer[]>();
  const answer: FakeAiRuntime['answer'] = (answers, model = EVERY_MODEL) => {
    scripts.set(model, Array.isArray(answers) ? [...answers] : [answers]);
  };
  const reset = () => { calls.length = 0; scripts.clear(); };
  const nextAnswer = (model: string): FakeAnswer => {
    const list = scripts.get(model) ?? scripts.get(EVERY_MODEL) ?? [];
    return (list.length > 1 ? list.shift() : list[0]) ?? { kind: 'ok' };
  };

  const server = createServer((req, res) => {
    void (async () => {
      if (req.method === 'GET' && req.url === '/__fake/calls') return send(res, 200, { calls });
      if (req.url === AI_RUNTIME_ROUTES.health) return send(res, 200, { ok: true, service: 'fake-ai-runtime' });
      const body = await bodyOf(req);
      if (req.method === 'POST' && req.url === '/__fake/reset') { reset(); return send(res, 200, { ok: true }); }
      if (req.method === 'POST' && req.url === '/__fake/script') {
        answer(body.answers as FakeAnswer[], body.model as string | undefined);
        return send(res, 200, { ok: true });
      }
      if (req.url !== AI_RUNTIME_ROUTES.complete) return send(res, 404, { error: 'invalid_request', message: 'Not found' });
      if (req.headers[AI_RUNTIME_SECRET_HEADER] !== secret) return send(res, 401, { error: 'runtime_unauthorized', message: 'secret_mismatch' });

      const config = body.config as { provider: string; model: string };
      const request = body.request as FakeCall['request'] & { model?: string };
      const model = request.model || config.model;
      calls.push({ provider: config.provider, model, request });
      const next = nextAnswer(model);
      if (next.delayMs) await new Promise((resolve) => setTimeout(resolve, next.delayMs));
      if (res.destroyed) return;
      if (next.kind === 'error') {
        return send(res, 424, {
          error: 'provider_error', message: 'the fake provider failed', providerStatus: next.providerStatus ?? 503, errorClass: next.errorClass ?? 'overloaded',
        });
      }
      const full = next.kind === 'raw' ? next.answer : translated(request, next.kind === 'ok' ? next : {});
      const text = next.kind === 'cut' ? full.slice(0, Math.ceil(full.length / 2)) : full;
      const [promptTokens, completionTokens] = [Math.ceil(((request.systemPrompt ?? '').length + (request.prompt ?? '').length) / 4), Math.ceil(text.length / 4)];
      return send(res, 200, {
        ok: true,
        response: {
          text, model, provider: config.provider, promptTokens, completionTokens, totalTokens: promptTokens + completionTokens, latencyMs: next.delayMs ?? 1,
          finishReason: next.kind === 'cut' ? 'length' : 'stop',
        },
      });
    })().catch((err: unknown) => {
      if (!res.headersSent) send(res, 500, { error: 'internal', message: err instanceof Error ? err.message : String(err) });
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port ?? 0, '127.0.0.1', resolve);
  });
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    secret,
    calls,
    answer,
    reset,
    close: () => new Promise((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
}
