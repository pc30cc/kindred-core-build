/**
 * A run row the database refuses is written again without the refused column
 * only: the model, the tokens, the confidence and the metadata stay. The bare
 * core row is the last resort.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({
  rows: [] as Array<Record<string, unknown>>,
  refuse: (_row: Record<string, unknown>): string | null => null,
}));
vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => ({
    from: () => ({
      insert: (row: Record<string, unknown>) => ({
        select: () => ({
          single: async () => {
            db.rows.push(row);
            const message = db.refuse(row);
            return message ? { data: null, error: { message } } : { data: { id: `run-${db.rows.length}` }, error: null };
          },
        }),
      }),
    }),
  }),
}));

const { logRun } = await import('../../../server/services/ai-agent/logs.js');
const run = {
  workspaceId: 'ws', runType: 'auto_reply' as const, status: 'failed' as const, inputText: 'q', outputText: 'a',
  provider: 'openai', model: 'm-1', promptTokens: 10, completionTokens: 5, confidence: 0.8,
  kbArticleIds: ['not-a-uuid'], metadata: { topics: ['returns'] },
};

beforeEach(() => { db.rows = []; vi.spyOn(console, 'warn').mockImplementation(() => {}); });

describe('logRun', () => {
  it('keeps everything but the article ids the database refused', async () => {
    db.refuse = (row) => (row.kb_article_ids ? 'invalid input syntax for type uuid: "not-a-uuid"' : null);
    expect(await logRun({} as never, run)).toBe('run-2');
    expect(db.rows[1]).toMatchObject({
      provider: 'openai', model: 'm-1', prompt_tokens: 10, completion_tokens: 5, confidence: 0.8,
      metadata: { topics: ['returns'], log_enrichment_degraded: true },
    });
    expect(db.rows[1]).not.toHaveProperty('kb_article_ids');
  });

  it('drops the column an older schema does not have', async () => {
    db.refuse = (row) => ('confidence' in row ? "Could not find the 'confidence' column of 'ai_agent_runs' in the schema cache" : null);
    expect(await logRun({} as never, { ...run, kbArticleIds: [] })).toBe('run-2');
    expect(db.rows[1]).toMatchObject({ model: 'm-1', kb_article_ids: [], metadata: { topics: ['returns'] } });
  });

  it('still leaves the core row when the rest is refused as well', async () => {
    db.refuse = (row) => ('model' in row ? 'invalid input syntax for type uuid: "x"' : null);
    expect(await logRun({} as never, run)).toBe('run-3');
    expect(db.rows[2]).toMatchObject({ workspace_id: 'ws', output_text: 'a', metadata: { log_enrichment_degraded: true } });
  });
});
