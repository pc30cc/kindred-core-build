/**
 * Whether the workspace's AI credit is used up, or nearly: what the alerts
 * bell and the AI section tell its owner and admins (docs/billing/SIMPLE_BILLING.md,
 * phase 5). Read from the wallet the billing page shows (aiPacks.ts walletOf).
 *
 * Null (nothing to tell) unless credit decides whether the assistant answers:
 * AI billing is ENFORCED, the plan and the platform allow the assistant, and
 * the workspace has it on. Null too when any of it could not be read: an
 * alert is never raised on a guess.
 */
import type { ServerConfig } from '../../../config.js';
import { getServiceClient } from '../../../supabase.js';
import { MemoCache } from '../../../lib/memoCache.js';
import { getBillingMode } from '../../ai-billing/mode.js';
import { isAutoAnswerAllowedForWorkspace } from '../../ai-agent/platformGuards.js';
import { walletOf } from './aiPacks.js';

export type AiCreditLevel = 'empty' | 'low';

/** Little is left: less than this part of the last credit the workspace got. */
const LOW_PART = 0.1;
const TTL_MS = 30_000;

const levels = new MemoCache<AiCreditLevel | null>({
  name: 'ai-credit-level',
  ttlMs: () => TTL_MS,
  max: () => 5_000,
  // An owner who has just bought credit is not told otherwise for longer than the lifetime.
  serveStale: () => false,
});

export async function aiCreditLevel(config: ServerConfig, workspaceId: string): Promise<AiCreditLevel | null> {
  try {
    if ((await getBillingMode(config)) !== 'ENFORCED') return null;
    return await levels.get(workspaceId, () => readLevel(config, workspaceId));
  } catch (e) {
    console.warn('[billing-account] AI credit level:', e instanceof Error ? e.message : e);
    return null;
  }
}

async function readLevel(config: ServerConfig, workspaceId: string): Promise<AiCreditLevel | null> {
  const sb = getServiceClient(config);
  const { data: agent, error } = await sb
    .from('ai_agent_settings')
    .select('enabled, mode')
    .eq('workspace_id', workspaceId)
    .maybeSingle();
  if (error) throw new Error(error.message || 'AI settings read failed');
  const settings = agent as { enabled?: boolean | null; mode?: string | null } | null;
  if (settings?.enabled !== true || settings.mode === 'off') return null;
  if (!(await isAutoAnswerAllowedForWorkspace(config, workspaceId)).allowed) return null;

  const { wallet } = await walletOf(config, workspaceId);
  if (wallet.available <= 0) return 'empty';

  // The last monthly credit or pack; used-up ones count, a grant of nothing does not.
  const { data: last, error: lastError } = await sb
    .from('workspace_ai_balance_lots')
    .select('original_amount')
    .eq('workspace_id', workspaceId)
    .in('source_type', ['PLAN_ALLOWANCE', 'PURCHASED'])
    .gt('original_amount', 0)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (lastError) throw new Error(lastError.message || 'AI wallet read failed');
  const got = Number((last as { original_amount?: unknown } | null)?.original_amount);
  return Number.isFinite(got) && wallet.available < got * LOW_PART ? 'low' : null;
}
