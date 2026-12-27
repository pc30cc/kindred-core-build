/**
 * `visitor_transcript_claim` (migration 465) over fakeServiceDb's ledger, for
 * the route tests that run on it. The SQL itself is proven in
 * src/test/integration/chatControls465.pg.test.ts.
 */
import { randomUUID } from 'node:crypto';
import type { FakeServiceDb } from '../../conversations/fakeServiceDb';

const LEDGER = 'conversation_transcript_emails';
const DAY_MS = 24 * 60 * 60 * 1000;

export function transcriptClaim(db: FakeServiceDb, args: Record<string, unknown>): { data: unknown; error: unknown } {
  if (db.missing.has(LEDGER)) return { data: null, error: { code: '42P01', message: `relation "public.${LEDGER}" does not exist` } };
  const answer = (outcome: string, claim_id: string | null = null, retry_after: number | null = null) => ({ data: [{ outcome, claim_id, retry_after }], error: null });
  const rows = (db.tables[LEDGER] ||= []);
  const mine = rows.filter((r) => r.conversation_id === args.p_conversation_id && (r.status === 'sent' || r.status === 'sending'));
  if (mine.length >= Number(args.p_per_conversation)) return answer('limit_reached');
  const last = Math.max(0, ...mine.map((r) => Date.parse(String(r.created_at))));
  const wait = Math.ceil((last + Number(args.p_cooldown_seconds) * 1000 - Date.now()) / 1000);
  if (wait > 0) return answer('rate_limited', null, wait);
  const today = rows.filter((r) => r.workspace_id === args.p_workspace_id && Date.parse(String(r.created_at)) > Date.now() - DAY_MS);
  if (today.length >= Number(args.p_per_workspace_day)) return answer('workspace_limit');
  const id = randomUUID();
  rows.push({ id, workspace_id: args.p_workspace_id, conversation_id: args.p_conversation_id, status: 'sending', created_at: new Date().toISOString() });
  return answer('claimed', id);
}
