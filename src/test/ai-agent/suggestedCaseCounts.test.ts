// @vitest-environment node
/** The suggested tests' totals count every row of one workspace, past what a list returns; unread is null, never 0. */
import { expect, it } from 'vitest';
import { countSuggestedCases } from '../../../server/services/ai-agent/regressionSuggestions';
import { KnowledgeTables } from './helpers/knowledgeTables';

const rows = (status: string, n: number, workspace_id = 'ws') => Array.from({ length: n }, () => ({ workspace_id, status }));

it('counts each state of the workspace', async () => {
  const db = new KnowledgeTables({
    ai_agent_suggested_test_cases: [...rows('pending', 600), ...rows('rejected', 2), ...rows('converted', 3, 'other')],
  }, 500);
  expect(await countSuggestedCases(db.client() as never, 'ws')).toEqual({ pending: 600, converted: 0, rejected: 2 });
  db.failOn.add('ai_agent_suggested_test_cases:select');
  expect(await countSuggestedCases(db.client() as never, 'ws')).toBeNull();
});
