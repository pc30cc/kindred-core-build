/**
 * The workspace's own AI model (server/routes/ai-agent/modelChoice.ts; plan
 * key `ai_model_choice`, shared/aiModelChoice.ts).
 *
 * GET answers what the AI section's Behavior page shows: `locked` (the plan
 * does not allow choosing: no model names at all), `view` or `edit`, the
 * models on offer sorted by price with their approximate cost per
 * conversation in the account's currency, and the saved choice. PUT saves a
 * choice (null: the platform default). A refusal comes back as
 * AiModelChoiceError with the server's code (`plan_upgrade_required`,
 * `model_not_available`, `owner_or_admin_required`, `migration_required`).
 *
 * Kept out of the aiAgentApi aggregate on purpose (its method count is
 * pinned).
 */
import { API_BASE } from '@/lib/apiBase';
import { currentEdition } from '@/lib/edition';
import { formatToman } from '@/lib/money';
import { isRialCurrency } from '../../shared/edition';
import type { AiModelChoiceAccess, AiModelRef } from '../../shared/aiModelChoice';

export type { AiModelChoiceAccess, AiModelRef };

export interface ModelChoiceOption {
  provider: string;
  model: string;
  displayName: string;
  /** Approximate cost of one conversation in `currency` (IRR in Iran, shown as Toman); null when incomplete. */
  costPerConversation: number | null;
  /** ≈ conversations the plan's monthly AI credit pays for with this model. */
  conversationsWithCredit: number | null;
}

export interface ModelChoiceView {
  access: AiModelChoiceAccess;
  currency: string;
  options: ModelChoiceOption[];
  /** `inUse` false: kept but no longer offered; null: unknown (the catalog could not be read). */
  choice: { provider: string; model: string; displayName: string; inUse: boolean | null } | null;
  /** False while the catalog cannot be read: the card shows a neutral line and saves nothing. */
  catalogOk?: boolean;
  monthlyCreditIrr: number | null;
  estimateAssumed: boolean;
  available: boolean;
}

export class AiModelChoiceError extends Error {
  constructor(readonly code: string, readonly status: number) {
    super(code);
    this.name = 'AiModelChoiceError';
  }
}

async function call<T>(path: string, options?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}/api/ai-agent${path}`, {
    credentials: 'include',
    ...options,
    headers: { 'Content-Type': 'application/json', ...options?.headers },
  });
  const body = (await res.json().catch(() => ({}))) as { error?: unknown };
  if (!res.ok) throw new AiModelChoiceError(typeof body.error === 'string' ? body.error : `http_${res.status}`, res.status);
  return body as T;
}

export const aiModelChoiceApi = {
  get: (workspaceId: string) =>
    call<ModelChoiceView>(`/model-choice?workspaceId=${encodeURIComponent(workspaceId)}`),
  save: (workspaceId: string, choice: AiModelRef | null) =>
    call<ModelChoiceView>('/model-choice', { method: 'PUT', body: JSON.stringify({ workspaceId, choice }) }),
};

/** The key a model is selected by in a Select (provider and id; ids may contain "/"). */
export function modelOptionValue(ref: AiModelRef): string {
  return `${ref.provider}::${ref.model}`;
}

export function parseModelOptionValue(value: string): AiModelRef | null {
  const i = value.indexOf('::');
  if (i <= 0) return null;
  return { provider: value.slice(0, i), model: value.slice(i + 2) };
}

/** The react-query key of a workspace's model-choice view (the Behavior page's card and the playground share it). */
export const modelChoiceQueryKey = (workspaceId: string) => ['ai-model-choice', workspaceId] as const;

/**
 * An approximate amount in the account's currency: Toman in Iran (stored in
 * Rial), otherwise the currency itself with a few significant digits (a
 * conversation can cost a fraction of a cent). Never Rial.
 */
export function formatApproxCost(amount: number, currency: string, locale: string): string {
  if (isRialCurrency(currency)) {
    if (currentEdition() === 'iran') return formatToman(amount, locale, { maximumFractionDigits: amount < 100 ? 1 : 0 });
    return `${new Intl.NumberFormat(locale).format(Math.round(amount))} IRR`;
  }
  try {
    return new Intl.NumberFormat(locale, { style: 'currency', currency, maximumSignificantDigits: 2 }).format(amount);
  } catch {
    return `${new Intl.NumberFormat(locale, { maximumSignificantDigits: 2 }).format(amount)} ${currency}`;
  }
}
