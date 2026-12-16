/** Logic shared by the tabs of Super Admin → Providers → AI (no components here). */
import { useQueryClient } from '@tanstack/react-query';
import type { useI18n } from '@/i18n';
import { AI_MODELS_QUERY_KEY, AiModelsApiError, type AiModelRow, type AiModelsOverview } from '@/lib/aiModelsApi';

export const refKey = (r: { provider: string; model: string }) => `${r.provider}/${r.model}`;

export type Translate = ReturnType<typeof useI18n>['t'];

/** A translation, or the fallback when the key has none (t returns the key itself then). */
export function tOr(t: Translate, key: string, fallback: string, vars?: Record<string, string | number>): string {
  const value = t(key as never, vars as never);
  return value === key ? fallback : value;
}

/**
 * A server refusal in words: the section's own sentence for the code when it
 * has one (`adminAiModels.<section>.errors.<code>`), else the common one,
 * else "Could not save (code)".
 */
export function errorText(t: Translate, err: unknown, section?: 'models' | 'routing'): string {
  if (err instanceof AiModelsApiError) {
    const generic = t('adminAiModels.errors.generic', { code: err.code });
    const common = tOr(t, `adminAiModels.errors.${err.code}`, generic);
    return section ? tOr(t, `adminAiModels.${section}.errors.${err.code}`, common) : common;
  }
  return err instanceof Error ? err.message : String(err);
}

/** Re-reads the overview after a write (every tab reads it). */
export function useRefreshOverview(): () => Promise<void> {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: AI_MODELS_QUERY_KEY });
}

/** A customer amount in the overview's currency from an IRR figure. */
export function customerAmount(irr: number | null, overview: AiModelsOverview): number | null {
  if (irr === null) return null;
  if (overview.currency === 'IRR') return irr;
  return overview.walletRate ? irr / overview.walletRate : null;
}

/** Models that may be in the chain: enabled, priced, not retired, on a usable provider, chat. */
export function routableModels(overview: AiModelsOverview): AiModelRow[] {
  const usable = new Set(overview.providers.filter((p) => p.usable).map((p) => p.id));
  return overview.models.filter((m) => m.kind === 'chat' && m.selectable && m.priced && m.lifecycle !== 'retired' && usable.has(m.provider));
}

/** Moves item `i` one place up (-1) or down (+1); out of range leaves the list as it is. */
export function moveItem<T>(list: readonly T[], i: number, delta: -1 | 1): T[] {
  const j = i + delta;
  if (j < 0 || j >= list.length) return [...list];
  const next = [...list];
  [next[i], next[j]] = [next[j], next[i]];
  return next;
}

/** The banners the overview calls for, most urgent first. */
export function overviewBanners(o: AiModelsOverview): Array<{ key: string; tone: 'warn' | 'info'; models?: string }> {
  const out: Array<{ key: string; tone: 'warn' | 'info'; models?: string }> = [];
  const inChain = o.models.filter((m) => m.chainPosition !== null);
  const dead = inChain.filter((m) => m.health.state === 'dead').map((m) => m.model);
  if (dead.length) out.push({ key: 'deadInChain', tone: 'warn', models: dead.join(', ') });
  const notListed = inChain.filter((m) => m.notListedByProvider || m.lifecycle === 'retired').map((m) => m.model);
  if (notListed.length) out.push({ key: 'notListed', tone: 'warn', models: notListed.join(', ') });
  if (!o.encryptionAvailable) out.push({ key: 'encryption', tone: 'warn' });
  if (!o.runtimeConfigured) out.push({ key: 'runtime', tone: 'warn' });
  if (!o.priceComplete) out.push({ key: 'priceIncomplete', tone: 'warn' });
  if (!o.routing || !o.routing.chain.length) out.push({ key: 'noRouting', tone: 'info' });
  else if (!o.routing.embedding) out.push({ key: 'noEmbedding', tone: 'info' });
  if (o.legacy && !o.legacy.imported) out.push({ key: 'legacy', tone: 'info' });
  return out;
}

