/**
 * An import keeps how much of its file was read: whether the plan's number of
 * lines cut it short, and how many lines were no log lines. The list of
 * imports says the same as the upload's own answer.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeDb, type FakeDb } from '../commerce/support/fakeSupabase';

const state = vi.hoisted(() => ({ db: null as unknown as FakeDb }));
vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => state.db.client }));

const { createImport, listImports } = await import('../../../server/services/botAnalytics/importService.js');

const visit = (path: string) =>
  `203.0.113.5 - - [10/Sep/2026:14:32:01 +0000] "GET ${path} HTTP/1.1" 200 10 "-" "Mozilla/5.0 (compatible; GPTBot/1.1; +https://openai.com/gptbot)"`;
const config = {} as never;
const upload = (lines: string[], maxLines: number) =>
  createImport(config, { workspaceId: 'ws-1', userId: 'u-1', filename: 'access.log', content: lines.join('\n'), maxLines });

beforeEach(() => { state.db = createFakeDb({ bot_log_imports: [], bot_visits: [] }); });

describe('what an import says of its file', () => {
  it('a file over the line limit is listed as cut, with the lines that were read', async () => {
    const answer = await upload([visit('/a'), visit('/b'), visit('/c')], 2);
    expect(answer).toMatchObject({ truncated: true, totalLines: 2, unparsedLines: 0 });
    expect(await listImports(config, 'ws-1')).toEqual([expect.objectContaining({ truncated: true, totalLines: 2, unparsedLines: 0 })]);
  });

  it('lines that are no log lines are counted in the list too', async () => {
    const answer = await upload([visit('/a'), 'not a log line', 'nor is this'], 10);
    expect(answer).toMatchObject({ truncated: false, unparsedLines: 2 });
    expect(await listImports(config, 'ws-1')).toEqual([expect.objectContaining({ truncated: false, unparsedLines: 2 })]);
  });

  it('a file read whole says neither, nor does an import from before the columns', async () => {
    await upload([visit('/a')], 10);
    state.db.tables.bot_log_imports.push({ id: 'old', workspace_id: 'ws-1', filename: 'old.log', format: 'auto', total_lines: 5, matched_bot_lines: 1 });
    for (const row of await listImports(config, 'ws-1')) expect(row).toMatchObject({ truncated: false, unparsedLines: 0 });
  });
});
