/**
 * Deleting a funnel, an AI-visibility topic or a bot log import answers ok
 * only when the database deleted it, and an id that is none is refused. A
 * refused bot log upload names its cause.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeServiceDb, fakeServiceClient, type FakeServiceDb } from '../conversations/fakeServiceDb';

const state = vi.hoisted(() => ({ db: null as unknown as FakeServiceDb, maxLines: 10 }));
vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeServiceClient(state.db) }));
vi.mock('../../../server/lib/workspaceAuth.js', () => ({ authorizeWorkspaceAccess: async () => ({ userId: 'u-1' }) }));
vi.mock('../../../server/services/botAnalytics/limits.js', async (original) => ({
  ...(await original<object>()), resolveBotAnalyticsLimits: async () => ({ limits: { bot_analytics_max_log_lines: state.maxLines } }),
}));

const { deleteFunnel } = await import('../../../server/services/webAnalytics/eventsService.js');
const { deleteTopic } = await import('../../../server/services/brandRadar/settingsService.js');
const { deleteImport, hasAnyImport } = await import('../../../server/services/botAnalytics/importService.js');
const { webAnalyticsRouter } = await import('../../../server/routes/webAnalytics.js');
const { brandRadarRouter } = await import('../../../server/routes/brandRadar.js');
const { botAnalyticsRouter } = await import('../../../server/routes/botAnalytics.js');

const config = {} as never;
const ID = '11111111-1111-4111-8111-111111111111';
const CASES = [
  ['funnel', 'web_analytics_funnels', deleteFunnel, webAnalyticsRouter, 'funnelId'],
  ['topic', 'brand_radar_topics', deleteTopic, brandRadarRouter, 'topicId'],
  ['import', 'bot_log_imports', deleteImport, botAnalyticsRouter, 'importId'],
] as const;

beforeEach(() => { state.db = createFakeServiceDb(); });

type Handler = (req: unknown, res: unknown, next?: unknown) => Promise<unknown>;
type Layer = { route?: { path: string; methods: Record<string, boolean>; stack: Array<{ handle: Handler }> } };

describe.each(CASES)('a %s', (_name, table, remove, router, param) => {
  it('is deleted in its own workspace only', async () => {
    state.db.tables[table] = [{ id: ID, workspace_id: 'ws-1' }];
    await remove(config, 'ws-2', ID);
    expect(state.db.tables[table]).toHaveLength(1);
    await remove(config, 'ws-1', ID);
    expect(state.db.tables[table]).toHaveLength(0);
  });

  it('the database did not delete is an error', async () => {
    state.db.tables[table] = [{ id: ID, workspace_id: 'ws-1' }];
    state.db.failing.add(table);
    await expect(remove(config, 'ws-1', ID)).rejects.toThrow();
  });

  it('with an id that is none is a 400', async () => {
    const layer = (router as unknown as { stack: Layer[] }).stack.find((l) => l.route?.methods.delete && l.route.path.endsWith(`:${param}`))!;
    const answer = { status: 200, body: null as unknown };
    const res = { status(code: number) { answer.status = code; return res; }, json(body: unknown) { answer.body = body; return res; } };
    await layer.route!.stack.at(-1)!.handle({ params: { workspaceId: 'ws-1', [param]: 'nope' }, serverConfig: config }, res);
    expect(answer.status).toBe(400);
    expect(state.db.reads).toEqual([]);
  });
});

it('a failed read of the imports is not "no imports yet"', async () => {
  state.db.failing.add('bot_log_imports');
  await expect(hasAnyImport(config, 'ws-1')).rejects.toThrow();
});

it('a bot log upload is refused by its cause: too large a file, an empty one, or a plan without uploads', async () => {
  const layer = (botAnalyticsRouter as unknown as { stack: Layer[] }).stack.find((l) => l.route?.methods.post && l.route.path.endsWith('/imports'))!;
  const upload = async (data: string) => {
    const answer = { status: 200, body: null as unknown };
    const res = { status(code: number) { answer.status = code; return res; }, json(body: unknown) { answer.body = body; return res; } };
    await layer.route!.stack.at(-1)!.handle({ params: { workspaceId: 'ws-1' }, body: { filename: 'a.log', data }, serverConfig: config }, res);
    return answer;
  };
  expect(await upload('A'.repeat(21 * 1024 * 1024 + 1))).toEqual({ status: 413, body: { error: 'bot_import_too_large' } });
  expect(await upload('')).toEqual({ status: 400, body: { error: 'bot_import_empty' } });
  state.maxLines = 0;
  expect(await upload('QQ==')).toEqual({ status: 403, body: { error: 'bot_import_not_in_plan', upgrade_required: true } });
});
