/**
 * Turns the chat widget's home cards (`widget_home_cards`,
 * docs/visitor-widget/P2C.md §5) on for a brand's paid plans. The same thing
 * the plan editor's switch does, for all of them at once, and never on its
 * own: WITHOUT `--apply` IT WRITES NOTHING and prints what it would change.
 *
 * It runs inside one brand's backend container, on that brand's database.
 * `scripts/` is not in the image, so copy the file in first:
 *
 *   docker exec <container> mkdir -p /scripts
 *   docker cp plan-home-cards.mts <container>:/scripts/plan-home-cards.mts
 *   docker exec -w /app <container> npx tsx /scripts/plan-home-cards.mts
 *   docker exec -w /app <container> npx tsx /scripts/plan-home-cards.mts --apply --actor=<platform admin id>
 *
 *   --apply            write; needs --actor
 *   --actor=<uuid>     the platform admin the change is recorded under
 *   --include-hidden   hidden plans too (they are left alone otherwise)
 *
 * Plans are chosen by what they are (active, not free, with a price), never
 * by slug. A plan's `entitlements` are stored whole, so each plan is read
 * again and written as stored plus the one key, only while nobody changed it
 * in between; a plan somebody did change is reported and left. Each write
 * goes through what the plan editor's save uses: the same validation, change
 * record and refresh of the workspaces on the plan.
 */
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { loadConfig, type ServerConfig } from '../server/config.js';
import { closeDataLayer } from '../server/db/index.js';
import { isGlobalAdminOrThrow } from '../server/middleware/adminBypass.js';
import { recordAdminChange } from '../server/services/auditLog.js';
import { validatePlanPayload } from '../server/services/billing/capabilityRegistry.js';
import { handlePlanDefinitionChanged } from '../server/services/billing/entitlementChange.js';
import type { PlanDefinitionLike } from '../server/services/billing/entitlementFanout.js';
import { getPlatformEdition } from '../server/services/platformRegion.js';
import { getServiceClient } from '../server/supabase.js';
import { isCurrencyAllowedInEdition, type Edition } from '../shared/edition.js';

export const HOME_CARDS_KEY = 'widget_home_cards';

export interface PlanRow {
  id: string;
  slug: string;
  name?: string | null;
  is_active?: boolean | null;
  is_free?: boolean | null;
  is_hidden?: boolean | null;
  prices?: unknown;
  entitlements?: Record<string, unknown> | null;
  updated_at?: string | null;
}

/** A monthly or yearly price above zero, in a currency the brand sells in. */
export function hasPrice(plan: Pick<PlanRow, 'prices'>, edition: Edition): boolean {
  if (!plan.prices || typeof plan.prices !== 'object') return false;
  return Object.entries(plan.prices as Record<string, unknown>).some(([currency, price]) => {
    if (!isCurrencyAllowedInEdition(currency, edition) || !price || typeof price !== 'object') return false;
    const { monthly, yearly } = price as { monthly?: unknown; yearly?: unknown };
    return Number(monthly) > 0 || Number(yearly) > 0;
  });
}

/** Why a plan is left alone; null: it is a paid plan. */
export function skippedBecause(plan: PlanRow, options: { edition: Edition; includeHidden?: boolean }): string | null {
  if (plan.is_active === false) return 'not active';
  if (plan.is_free === true) return 'free';
  if (!hasPrice(plan, options.edition)) return 'no price';
  if (plan.is_hidden === true && !options.includeHidden) return 'hidden (--include-hidden)';
  return null;
}

/** The stored entitlements with the one key on, every other kept as it is; null: it is on already. */
export function withHomeCards(stored: Record<string, unknown> | null | undefined): Record<string, unknown> | null {
  if (stored?.[HOME_CARDS_KEY] === true) return null;
  return { ...(stored ?? {}), [HOME_CARDS_KEY]: true };
}

export type PlanOutcome = 'skipped' | 'already_on' | 'would_turn_on' | 'turned_on' | 'changed_meanwhile' | 'invalid' | 'failed';
export interface PlanResult { slug: string; outcome: PlanOutcome; detail?: string }

export interface RunOptions {
  apply?: boolean;
  actor?: string | null;
  includeHidden?: boolean;
  log?: (line: string) => void;
  /** Test only: between the read of a plan and its write. */
  beforeWrite?: (planId: string) => Promise<void>;
}

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

export async function planHomeCards(config: ServerConfig, options: RunOptions = {}): Promise<{ edition: Edition; results: PlanResult[] }> {
  const log = options.log ?? ((line: string) => { console.log(line); });
  const apply = options.apply === true;
  const actor = options.actor ?? null;
  if (apply && (!actor || !UUID.test(actor) || !(await isGlobalAdminOrThrow(config, actor)))) {
    throw new Error('--apply needs --actor=<the id of a platform admin>');
  }
  // Throws while it cannot be told: prices are read by the brand's currencies.
  const edition = await getPlatformEdition(config);
  const sb = getServiceClient(config);
  const { data, error } = await sb.from('billing_plans').select('*').order('sort_order', { ascending: true });
  if (error) throw new Error(`plans not read: ${error.message}`);

  log(`Brand edition: ${edition}. ${apply ? 'APPLYING.' : 'Dry run: nothing is written.'}`);
  const results: PlanResult[] = [];
  const done = (plan: PlanRow, outcome: PlanOutcome, detail?: string) => {
    results.push({ slug: plan.slug, outcome, ...(detail ? { detail } : {}) });
    log(`  ${plan.slug} (${plan.name ?? ''}): ${outcome.replaceAll('_', ' ')}${detail ? `: ${detail}` : ''}`);
  };

  for (const listed of (data ?? []) as PlanRow[]) {
    const listedSkip = skippedBecause(listed, { edition, includeHidden: options.includeHidden });
    if (listedSkip) { done(listed, 'skipped', listedSkip); continue; }
    // As it is at this moment: what is written is this row's entitlements.
    const read = await sb.from('billing_plans').select('*').eq('id', listed.id).maybeSingle();
    if (read.error || !read.data) { done(listed, 'failed', read.error?.message ?? 'gone'); continue; }
    const plan = read.data as PlanRow;
    const skip = skippedBecause(plan, { edition, includeHidden: options.includeHidden });
    if (skip) { done(plan, 'skipped', skip); continue; }
    const entitlements = withHomeCards(plan.entitlements);
    if (!entitlements) { done(plan, 'already_on'); continue; }

    const problems = validatePlanPayload({ entitlements }).issues.filter((issue) => issue.level === 'error');
    if (problems.length) { done(plan, 'invalid', problems.map((issue) => issue.message).join('; ')); continue; }
    const before = plan.entitlements?.[HOME_CARDS_KEY];
    const change = `${HOME_CARDS_KEY} ${before === undefined ? 'not set' : String(before)} -> true`;
    if (!apply) { done(plan, 'would_turn_on', change); continue; }

    await options.beforeWrite?.(plan.id);
    const write = sb.from('billing_plans').update({ entitlements, updated_at: new Date().toISOString() }).eq('id', plan.id);
    const saved = await (plan.updated_at ? write.eq('updated_at', plan.updated_at) : write.is('updated_at', null)).select().maybeSingle();
    if (saved.error) { done(plan, 'failed', saved.error.message); continue; }
    if (!saved.data) { done(plan, 'changed_meanwhile', 'not written; run it again'); continue; }

    await recordAdminChange(config, sb, {
      actorId: actor, action: 'admin.plan.updated', entityType: 'billing_plan', entityId: plan.id,
      before: plan, after: saved.data, about: { plan: plan.slug },
    });
    const refresh = await handlePlanDefinitionChanged(config, plan.id, {
      previous: plan as PlanDefinitionLike, next: saved.data as PlanDefinitionLike,
    });
    done(plan, 'turned_on', refresh.ok ? change : `${change}; the refresh of its workspaces was not queued, save the plan once in the editor`);
  }
  return { edition, results };
}

/** The command line; an argument it does not know stops it, so a mistyped one never passes for a dry run or a wider one. */
export function parseArgs(argv: readonly string[]): Pick<RunOptions, 'apply' | 'actor' | 'includeHidden'> {
  const out: Pick<RunOptions, 'apply' | 'actor' | 'includeHidden'> = {};
  for (const arg of argv) {
    if (arg === '--apply') out.apply = true;
    else if (arg === '--include-hidden') out.includeHidden = true;
    else if (arg.startsWith('--actor=')) out.actor = arg.slice('--actor='.length).trim();
    else throw new Error(`unknown argument ${arg}`);
  }
  return out;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  try {
    const { results } = await planHomeCards(loadConfig(), parseArgs(process.argv.slice(2)));
    if (results.some((r) => ['changed_meanwhile', 'invalid', 'failed'].includes(r.outcome))) process.exitCode = 1;
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  } finally {
    // The other processes' caches are told on the next turn of the loop (lib/cacheBus.ts).
    await new Promise((resolve) => { setTimeout(resolve, 500); });
    await closeDataLayer();
  }
}
