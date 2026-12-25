/**
 * What the plan's refusals say on screen, in the panel's language, with where
 * the plan is upgraded.
 *
 * The server's plan checks (server/middleware/featureGating.ts) answer in
 * English ("Limit reached: max_contacts", "Feature not available on your
 * current plan"), with `upgrade_required` and the `feature` it is about. The
 * error texts (src/lib/errorText.ts, so every toast and `readableError`) come
 * through here with the text alone; a page that has the whole answer passes
 * its Error (an API error's `body`) or the body itself.
 */
import { messagesNow } from '@/i18n/messagesNow';

const LIMIT_TEXT = /^Limit reached: ([a-z0-9_]+)$/i;
const NOT_IN_PLAN_TEXT = /^(?:Feature not available on your current plan|Module '[^']*' is not enabled|Channel '[^']*' is not available on your plan)$/i;

function sentence(which: 'limit' | 'feature', key: string): string {
  const words = messagesNow().planRefusal;
  const known = words.limits as Record<string, string | undefined>;
  return which === 'feature' ? words.feature : known[key] ?? words.limit;
}

/** The sentence for a plan's refusal, or null when `answer` is not one. */
export function planRefusalText(answer: unknown): string | null {
  const from = (answer ?? {}) as { body?: unknown; message?: unknown; error?: unknown };
  const body = (from.body ?? answer ?? {}) as { upgrade_required?: unknown; feature?: unknown; error?: unknown; limit?: unknown };
  const text = [answer, body.error, from.message].find((v): v is string => typeof v === 'string')?.trim() ?? '';
  const limited = LIMIT_TEXT.exec(text);
  if (limited) return sentence('limit', limited[1].toLowerCase());
  if (NOT_IN_PLAN_TEXT.test(text)) return sentence('feature', '');
  // More at once than the plan has room for (a contacts import) names its feature and limit.
  if (body.upgrade_required === true && text === 'limit_exceeded' && typeof body.feature === 'string') return sentence('limit', body.feature);
  return null;
}
