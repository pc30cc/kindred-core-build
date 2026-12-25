// @vitest-environment node
/**
 * 387 — the plan's number of AI knowledge files holds for files sent at the
 * same time: ai_file_source_create() counts and writes under one lock per
 * workspace. On a database built by the whole chain, through the real upload
 * (queueAiFileIngest) over the real data layer; only the file storage and the
 * plan's numbers are stood in for.
 *
 * Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createFullChainDatabase, type FullChainDatabase } from './fullChainDatabase';

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;

const plan = vi.hoisted(() => ({ files: 3 }));
vi.mock('../../../server/services/ai-agent/limits.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/ai-agent/limits.js')>()),
  // As the resolver answers: an unlimited count is the most there is, and named.
  resolveAiAgentDataLimits: async () => ({
    limits: { ai_kb_file_count: plan.files === -1 ? 2_147_483_647 : plan.files, ai_kb_file_size_mb: 5 },
    unlimited: plan.files === -1 ? ['ai_kb_file_count'] : [],
  }),
}));
vi.mock('../../../server/services/storage/index.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/storage/index.js')>()),
  resolveStorageConfig: async () => ({ provider: 'local', publicUrl: 'https://files.test', maxFileSizeMB: 5 }),
  uploadFile: async () => ({ success: true }),
}));

suite('387 — the AI files of a workspace stay within its plan', () => {
  let chain: FullChainDatabase;
  let config: never;
  let ingestion: typeof import('../../../server/services/ai-agent/files/fileIngestion.js');
  let ws: string;
  const owner = randomUUID();
  const q = async (sql: string, params: unknown[] = []) => (await chain.db.query(sql, params)).rows as Record<string, unknown>[];
  const files = async (workspace = ws) => q(
    `SELECT name, status FROM public.ai_data_sources WHERE workspace_id = $1 AND source_type = 'file' ORDER BY name`, [workspace]);
  const newWorkspace = async () => {
    const id = randomUUID();
    await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Acme', $2, $3)`, [id, `ws-${id.slice(0, 8)}`, owner]);
    return id;
  };
  /** The upload's answer: 'stored', or the refusal's code. */
  const upload = async (name: string, opts: { bypassPlanLimits?: boolean } = {}, workspace = ws): Promise<string> => {
    return ingestion.queueAiFileIngest(config, {
      workspaceId: workspace, userId: owner, fileName: name, mimeType: 'text/plain', buffer: Buffer.from(name),
    }, opts).then(() => 'stored', (e: { code: string }) => e.code);
  };

  beforeAll(async () => {
    chain = await createFullChainDatabase(DSN!, `ai_file_count_387_${Date.now()}`);
    await q(`INSERT INTO public.profiles (id, email, full_name) VALUES ($1, 'owner@test.local', 'Owner')`, [owner]);
    Object.assign(process.env, {
      DATABASE_URL: chain.url,
      PLATFORM_SIGNING_SECRET: 'signing-secret-for-this-test-only-0123456789',
      SUPABASE_URL: 'https://legacy-project.supabase.co',
      SUPABASE_ANON_KEY: 'legacy-anon-key-value',
      SUPABASE_SERVICE_ROLE_KEY: 'legacy-service-role-key-value-at-least-32',
      CORS_ORIGINS: 'http://127.0.0.1',
    });
    delete process.env.DATABASE_MODE;
    config = (await import('../../../server/config.js')).loadConfig() as never;
    ingestion = await import('../../../server/services/ai-agent/files/fileIngestion.js');
  }, 600_000);

  afterAll(async () => {
    const { closeDataLayer } = await import('../../../server/db/index.js');
    await closeDataLayer().catch(() => undefined);
    await chain?.drop();
  });

  beforeEach(async () => {
    plan.files = 3;
    ws = await newWorkspace();
  });

  it('of files sent at the same time, only as many as the plan has room for are stored', { timeout: 30_000 }, async () => {
    expect(await upload('first.txt')).toBe('stored');
    const answers = await Promise.all(Array.from({ length: 8 }, (_, i) => upload(`together-${i}.txt`)));
    expect(answers.filter((a) => a === 'stored')).toHaveLength(2);
    expect(answers.filter((a) => a === 'file_count_limit_reached')).toHaveLength(6);
    expect(await files()).toHaveLength(3);
    expect((await q(`SELECT count(*)::int AS n FROM public.ai_source_sync_jobs WHERE workspace_id = $1`, [ws]))[0].n).toBe(3);
  });

  it('a deleted file leaves its place; another workspace has its own', async () => {
    for (const name of ['a.txt', 'b.txt', 'c.txt']) expect(await upload(name)).toBe('stored');
    expect(await upload('d.txt')).toBe('file_count_limit_reached');
    expect(await upload('d.txt', {}, await newWorkspace())).toBe('stored');
    await q(`UPDATE public.ai_data_sources SET status = 'deleted' WHERE workspace_id = $1 AND name = 'a.txt'`, [ws]);
    expect(await upload('d.txt')).toBe('stored');
  });

  it('no limit: a plan without one, and the Super Admin\'s upload', async () => {
    plan.files = 0;
    expect(await upload('a.txt')).toBe('file_count_limit_reached');
    expect(await upload('a.txt', { bypassPlanLimits: true })).toBe('stored');
    plan.files = -1;
    expect(await upload('b.txt')).toBe('stored');
  });

  it('writes the row the upload wrote before', async () => {
    await upload('faq.txt');
    const [row] = await q(`SELECT * FROM public.ai_data_sources WHERE workspace_id = $1`, [ws]);
    expect(row).toMatchObject({
      source_type: 'file', name: 'faq.txt', base_url: null, status: 'syncing', include_rules: [], exclude_rules: [],
      crawl_depth: 1, max_pages: 1, refresh_interval: 'manual',
      metadata: { original_file_name: 'faq.txt', uploaded_by: owner, job_status: 'queued', storage_provider: 'local' },
    });
  });

  it('only service_role reaches the function, and its search_path is pinned', async () => {
    const sig = 'public.ai_file_source_create(uuid, text, jsonb, integer)';
    const [f] = await q(
      `SELECT prosecdef, proconfig, has_function_privilege('anon', oid, 'EXECUTE') AS anon,
              has_function_privilege('authenticated', oid, 'EXECUTE') AS authenticated,
              has_function_privilege('service_role', oid, 'EXECUTE') AS service_role
         FROM pg_proc WHERE oid = $1::regprocedure`, [sig]);
    expect(f).toEqual({ prosecdef: true, proconfig: ['search_path=public, pg_temp'], anon: false, authenticated: false, service_role: true });
  });
});
