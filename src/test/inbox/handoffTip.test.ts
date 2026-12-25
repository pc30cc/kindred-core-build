import { describe, expect, it } from 'vitest';
import { loadLocaleMessages, type TranslationKey } from '@/i18n';
import { handoffTip } from '@/lib/ai-agent/runReason';

/** Every code `ai_handoff_reason` may hold (handoffState.ts HandoffReason, and the engine's own). */
const CODES = [
  'human_request', 'no_kb_match', 'low_confidence', 'max_replies', 'max_replies_reached', 'rate_limited',
  'no_credits', 'plan_limit_reached', 'no_ai_provider', 'owner_policy_low_confidence', 'explicit_human_request',
  'routing_rule', 'human_only_action', 'owner_policy', 'insufficient_verified_info_requires_human',
];

function lookup(node: unknown, path: string): unknown {
  if (!node || typeof node !== 'object') return undefined;
  const o = node as Record<string, unknown>;
  if (path in o) return o[path];
  const parts = path.split('.');
  for (let i = parts.length - 1; i > 0; i -= 1) {
    const found = lookup(o[parts.slice(0, i).join('.')], parts.slice(i).join('.'));
    if (found !== undefined) return found;
  }
  return undefined;
}

describe('why the AI handed a chat over, in the Inbox', () => {
  it('is Persian throughout in the Persian panel', async () => {
    const fa = await loadLocaleMessages('fa');
    const t = (key: TranslationKey) => String(lookup(fa, key) ?? key);
    for (const code of [...CODES, 'fallback', 'manual', 'a_code_added_later', '', null, undefined]) {
      expect(handoffTip(t, code), String(code)).not.toMatch(/[A-Za-z]/);
    }
    for (const code of CODES) expect(handoffTip(t, code), code).toContain(t('inbox.handoffReason'));
    expect(t('inbox.timeline.ai')).not.toMatch(/[A-Za-z]/);
  });
});
