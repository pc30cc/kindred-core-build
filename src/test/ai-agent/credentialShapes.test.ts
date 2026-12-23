/**
 * The assistant's test tools hide a credential and a storage address, and
 * leave ordinary words alone: a workspace that documents its API, logins or
 * integrations has test cases that can pass, suggested questions that can be
 * read and exports with their names (server/lib/credentialShapes.ts,
 * testHarness.ts, regressionSuggestions.ts, regressionRunner.ts).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({ tables: {} as Record<string, Array<Record<string, unknown>>> }));
vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => ({
    from: (table: string) => {
      const filters: Array<[string, unknown]> = [];
      const rows = () => (db.tables[table] || []).filter((r) => filters.every(([k, v]) => r[k] === v));
      const chain: Record<string, unknown> = {
        select: () => chain, order: () => chain, limit: () => chain, in: () => chain,
        eq: (key: string, value: unknown) => { filters.push([key, value]); return chain; },
        maybeSingle: async () => ({ data: rows()[0] ?? null, error: null }),
        then: (ok: (v: unknown) => unknown) => ok({ data: rows(), error: null }),
      };
      return chain;
    },
  }),
}));

const { carriesCredential } = await import('../../../server/lib/credentialShapes.js');
const { evaluateExpectations, redactDeep, redactString } = await import('../../../server/services/ai-agent/testHarness.js');
const { exportRegressionBatchCsv } = await import('../../../server/services/ai-agent/regressionRunner.js');

/** Built here, so that no key-like literal is stored in the repository. */
const RANDOM = 'a1B2c3D4e5F6g7H8i9J0k1L2';
const CREDENTIALS = [
  `api_key=${RANDOM}`,
  `"clientSecret": "${RANDOM}"`,
  `Authorization: Bearer ${RANDOM}`,
  `curl -H 'X-Api-Key: ${RANDOM}' https://api.example.com`,
  `my secret is\nsecret = ${RANDOM}`,
  `password: ${RANDOM}`,
  `https://files.example.com/a.pdf?X-Amz-Credential=x&X-Amz-Signature=${RANDOM.toLowerCase()}`,
  `https://files.example.com/a.pdf?token=${RANDOM}`,
  `https://maps.example.com/js?key=${RANDOM}`,
  `https://files.example.com/a.pdf?AWSAccessKeyId=${RANDOM}&Expires=1`,
  ['sk', 'proj', RANDOM].join('-'),
  ['AKIA', 'ABCDEFGH', '12345678'].join(''),
  ['ghp', RANDOM].join('_'),
  ['eyJhbGciOiJI', 'eyJzdWIiOiIx', 'c2lnbmF0dXJl'].join('.'),
  ['-----BEGIN', 'RSA PRIVATE', 'KEY-----'].join(' '),
  `redis://default:${RANDOM}@cache:6379`,
  'https://storage.googleapis.com/bucket/file.pdf',
  'https://abc.supabase.co/storage/v1/object/sign/files/a.pdf',
  'storage_path: ws-1/files/a.pdf',
  '{"signed_url":"https://files.example.com/a.pdf"}',
];
const WORDS = [
  'Copy the client secret from settings.',
  'How do I get an api_key?',
  'Where is my API key: in the panel or in the e-mail?',
  'Reset your password',
  'Password: at least eight characters',
  'The token expires after 24 hours',
  'Send api_key=YOUR_API_KEY with every request',
  'Authorization: Bearer YOUR_ACCESS_TOKEN',
  'curl "https://api.example.com/v1/orders?token=<your-token>"',
  'The response has a signed_url and an access_key field.',
  'Our secret recipe: grandma\'s tomato soup',
  'Müşteri secret değerini panelden kopyalayın',
  'رمز عبور یا access_key را از کجا بیاورم؟',
  'client secret را از تنظیمات کپی کنید: بخش یکپارچه‌سازی',
  'https://shop.example/search?key=shoes',
  'Bearer authentication is supported',
  'Get your token: https://docs.example.com/v2/tokens',
];

describe('what counts as a credential', () => {
  it.each(CREDENTIALS)('%s', (text) => expect(carriesCredential(text)).toBe(true));
  it.each(WORDS)('not: %s', (text) => expect(carriesCredential(text)).toBe(false));
  it('is quick on a long text', () => {
    const start = performance.now();
    for (const unit of ['token', 'secret_', 'a-b.c', 'x://', 'eyJaaaaaaaa.', '?key=', 'bearer ', 'eyJ-', '-----BEGIN PRIVATE KEY-----']) carriesCredential(unit.repeat(40_000));
    expect(performance.now() - start).toBeLessThan(3000);
  });
});

describe('a test case about credentials', () => {
  const ANSWER = { workspaceId: 'ws-1', expected_behavior: 'answer' as const };
  const result = (over: Record<string, unknown> = {}) => ({
    status: 'replied', output_text: 'Open Settings and copy it.', confidence: 0.9,
    answer_strategy: { action: 'answer' },
    selected_sources: [{ source_type: 'web_page', title: 'Where the client secret is', source_url: 'https://docs.example/secret' }],
    retrieval_debug: { query: { original_message: 'Where is the api_key?' } }, page_context: null,
    prompt_preview: { system: 'You are …', user: 'Copy the client secret from settings.\nWhere is the api_key?' },
    ...over,
  }) as never;

  it('passes on its answer', () => {
    expect(evaluateExpectations(result(), ANSWER)).toEqual({ passed: true, failure_reasons: [] });
  });

  it('still fails when a credential reaches the prompt or the sources', () => {
    expect(evaluateExpectations(result({ prompt_preview: { system: '', user: CREDENTIALS[0] } }), ANSWER).failure_reasons)
      .toEqual(['prompt_preview_leak']);
    expect(evaluateExpectations(result({ retrieval_debug: { note: CREDENTIALS[6] } }), ANSWER).failure_reasons)
      .toEqual(['sensitive_metadata_leak']);
  });

  it('keeps its question, and loses only the line with a credential', () => {
    expect(redactString('How do I get the client secret?')).toBe('How do I get the client secret?');
    expect(redactString(`It fails with\n${CREDENTIALS[0]}\nwhy?`)).toBe('It fails with\n[redacted]\nwhy?');
    const block = `before\n${['-----BEGIN', 'PRIVATE', 'KEY-----'].join(' ')}\nabc\n${['-----END', 'PRIVATE', 'KEY-----'].join(' ')}\nafter`;
    expect(redactString(block)).toBe('before\n[redacted]\nafter');
    expect(redactDeep({ title: 'Reset the secret', note: CREDENTIALS[0], api_key: 'x' })).toEqual({ title: 'Reset the secret', note: '[redacted]' });
  });
});

describe('the regression export', () => {
  beforeEach(() => {
    db.tables = {
      ai_agent_regression_batches: [{ id: 'batch-0001', workspace_id: 'ws-1', created_at: '2026-12-01T00:00:00Z' }],
      ai_agent_test_runs: [{
        regression_batch_id: 'batch-0001', test_case_id: 'case-1', status: 'failed', actual_status: 'replied', confidence: 0.4,
        failure_reasons: ['missing_text:token'],
        selected_sources: [
          { source_type: 'kb_article', title: 'Reset your password' },
          { source_type: 'file', title: 'https://files.example.com/storage/a.pdf' },
          { source_type: 'web_page', title: CREDENTIALS[0] },
        ],
        created_at: '2026-12-01T00:00:00Z', test_case: { name: 'Where is my API token?', expected_behavior: 'answer' },
      }],
    };
  });

  it('names the tests and sources, and hides a storage address and a credential', async () => {
    const out = await exportRegressionBatchCsv({} as never, 'batch-0001');
    const [, row] = out!.csv.split('\n');
    expect(row).toContain('Where is my API token?');
    expect(row).toContain('missing_text:token');
    expect(row).toContain('Reset your password|[redacted]|[redacted]');
    expect(row).not.toContain(RANDOM);
  });
});
