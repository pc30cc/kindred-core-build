/**
 * ADMIN — AI PROVIDERS, MODELS, PRICES AND ROUTING (Super Admin → Providers → AI)
 *
 * Mounted at /api/admin/ai under the admin router; every route is for
 * platform admins only (the admin router's gate, and this router's own when
 * it is mounted alone). Runbook: docs/operations/AI_MODELS.md.
 *
 *   GET  /alerts                         the dashboard banner's marks (a dead model, a rejected
 *                                        key, an empty quota); empty before 307, never 409
 *   GET  /overview                       providers (redacted), catalog with open prices and customer
 *                                        prices, FX, multiplier, routing, health, the edition's currency
 *   PUT  /providers/:provider            enable, key (blank keeps it), base URL, org
 *   POST /providers/:provider/test       a connection test through the AI Runtime, stored
 *   POST /providers/:provider/sync       the provider's model list through the AI Runtime
 *   DELETE /providers/:provider/key      removes the key and turns the vendor off
 *   POST /models/import-suggestions      shared/ai/modelCatalog.ts, not enabled, no price
 *   PUT  /models/:provider/:model        enable, offer to workspaces, lifecycle, name, capabilities
 *   POST /models/:provider/:model/price  a new rate-card version (ai_publish_rate_card)
 *   POST /models/:provider/:model/test   one short call through the AI Runtime
 *   PUT  /routing                        default + ordered fallbacks + embedding + budget
 *   POST /routing/test                   one short call per chain entry
 *   POST /health/clear                   a dead or cooling mark cleared
 *   POST /import-legacy                  "Move the current key here"
 *   POST /profile/measure                the token profile of a conversation (30 days of agent_turn
 *                                        usage); saved only with { confirm: true, to, expect } (the
 *                                        window and the figures the Super Admin saw), audited, and
 *                                        only when the sample meets PROFILE_MIN_SAMPLE
 *   PUT  /profile/public-prices          "Use the measured profile for prices" (default off; needs a
 *                                        saved profile that meets the minimum)
 *   POST /legacy/remove-key              blank the legacy plaintext key (default_ai_provider)
 *
 * Rules: every write is audited (the services write audit_logs) and
 * publishes its cache scope; before migration 307 every route answers 409
 * migration_required; an unknown edition answers 503 where the answer
 * depends on it; "no price, no route" is 422 price_required. A key never
 * leaves the server: GET answers carry a flag and a fingerprint only.
 *
 * ISOLATION: this file is in the AI surface (src/test/security/
 * aiProviderIsolation.test.ts): no HTTP client here, the AI Runtime is
 * reached only through server/services/ai/runtimeClient.ts.
 */
import { Router, type NextFunction, type Request, type Response } from 'express';
import type { ServerConfig } from '../config.js';
import { getServiceClient } from '../supabase.js';
import { requirePlatformAdmin } from '../lib/workspaceAuth.js';
import { publishCacheInvalidation } from '../lib/cacheBus.js';
import { redactSecrets } from '../lib/redactSecrets.js';
import { isPluginCryptoConfigured } from '../lib/pluginCrypto.js';
import { EditionUnavailableError } from '../services/platformRegion.js';
import { getBillingMode } from '../services/ai-billing/mode.js';
import { inCurrency, priceContext } from '../services/ai/customerPrice.js';
import { AiRuntimeError, isAiRuntimeConfigured, runtimeTestConnection } from '../services/ai/runtimeClient.js';
import {
  AiMigrationRequiredError,
  importLegacyKey,
  listProvidersForAdmin,
  loadProviderSecrets,
  providerAiConfig,
  providerUsable,
  readLegacyDefaultProvider,
  recordProviderTest,
  removeLegacyPlaintextKey,
  removeProviderKey,
  saveProvider,
  type ProviderSecretRow,
} from '../services/ai/providerStore.js';
import {
  clearHealth,
  healthVerdict,
  importSuggestions,
  isPriced,
  lifecycleOf,
  modelKey,
  publishModelPrice,
  readCatalogModels,
  readHealthRows,
  readOpenPrices,
  readRouting,
  saveModel,
  saveRouting,
  type CatalogSnapshot,
  type CatalogWriteResult,
} from '../services/ai/catalog.js';
import { syncProviderModels } from '../services/ai/catalogSync.js';
import {
  effectivePlatformDefault,
  measureConversationProfile,
  publicConversationBasis,
  readConversationProfile,
  saveMeasuredProfile,
  setPublicPricesSwitch,
} from '../services/ai/conversationPricing.js';
import { parseFallbackModels } from '../services/ai/routing.js';
import { activeAiAlerts } from '../services/ai/healthAlerts.js';
import { CATALOG_PROVIDERS, catalogProvider, isCatalogProvider, isValidModelId, modelKindOf, suggestedModel } from '../../shared/ai/modelCatalog.js';
import { ROUTING_LIMITS, parseRoutingInput, type RouteRef } from '../../shared/ai/modelRouting.js';
import {
  DEFAULT_CONVERSATION_PROFILE,
  PROFILE_MIN_SAMPLE,
  conversationCostIrr,
  conversationCostUsd,
  perMillionIrr,
  profileInUse,
  profileSampleProblem,
  storedProfileQualifies,
  type ConversationProfile,
  type StoredConversationProfile,
} from '../../shared/ai/conversationCost.js';
import { planAiAllowance } from '../../shared/planLimits.js';

export const adminAiModelsRouter = Router();

interface AdminRequestContext {
  serverConfig: ServerConfig;
  adminUser?: { id: string };
}

function ctx(req: Request): AdminRequestContext {
  return req as Request & AdminRequestContext;
}

const cfg = (req: Request): ServerConfig => ctx(req).serverConfig;
const actorOf = (req: Request): { userId: string } => ({ userId: ctx(req).adminUser!.id });

// Platform admins only, whether or not the admin router's gate ran first.
adminAiModelsRouter.use(async (req: Request, res: Response, next: NextFunction) => {
  if (ctx(req).adminUser?.id) return next();
  const userId = await requirePlatformAdmin(req, res);
  if (!userId) return;
  ctx(req).adminUser = { id: userId };
  next();
});

type Handler = (req: Request, res: Response) => Promise<unknown>;

/** 409 before 307, 503 for an unknown edition, 500 (generic, redacted) for anything else. */
function route(handler: Handler) {
  return async (req: Request, res: Response) => {
    try {
      await handler(req, res);
    } catch (err) {
      if (res.headersSent) return;
      if (err instanceof AiMigrationRequiredError) return res.status(409).json({ error: 'migration_required' });
      if (err instanceof EditionUnavailableError) return res.status(err.status).json({ error: err.code });
      console.error('[admin-ai-models]', redactSecrets(err instanceof Error ? err.message : String(err)));
      return res.status(500).json({ error: 'internal_error' });
    }
  };
}

function answer<T extends object>(res: Response, result: CatalogWriteResult<T> | { ok: false; status: number; error: string; field?: string }, body?: (r: T) => unknown) {
  if ('error' in result) {
    return res.status(result.status).json({ error: result.error, ...(result.field ? { field: result.field } : {}) });
  }
  return res.json(body ? body(result as unknown as T) : { success: true });
}

/** Throws AiMigrationRequiredError when 307 is not applied (every write checks first). */
async function requireCatalog(config: ServerConfig): Promise<void> {
  const loaded = await loadProviderSecrets(config);
  if (loaded.status === 'missing') throw new AiMigrationRequiredError();
}

function paramModel(req: Request): string {
  return String(req.params.model ?? '');
}

/** A runtime failure in words safe for the Super Admin (redacted, bounded). */
function runtimeFailure(err: unknown): { code: string; message: string } {
  if (err instanceof AiRuntimeError) {
    return { code: err.code, message: redactSecrets(err.message).slice(0, 500) };
  }
  return { code: 'internal_error', message: redactSecrets(err instanceof Error ? err.message : String(err)).slice(0, 500) };
}

// ─── Overview ────────────────────────────────────────────────────────────

/** The profile in use (shared/ai/conversationCost.ts profileInUse) and the stored measurement, if any. */
async function readProfileRow(config: ServerConfig): Promise<{ profile: ConversationProfile; measured: boolean; stored: StoredConversationProfile | null; switchOn: boolean }> {
  const stored = await readConversationProfile(config);
  return { ...profileInUse(stored), stored: stored?.measured_at ? stored : null, switchOn: stored?.use_for_public_prices === true };
}

// The Super Admin dashboard's banner (owner decision 8). Read on every
// dashboard load, so it never answers 409: before 307 there is nothing to show.
adminAiModelsRouter.get('/alerts', route(async (req, res) => {
  res.json({ alerts: await activeAiAlerts(cfg(req)) });
}));

adminAiModelsRouter.get('/overview', route(async (req, res) => {
  const config = cfg(req);
  const providers = await listProvidersForAdmin(config); // 409 before 307
  const [models, prices, routing, healthRows, pc, profile, legacy, plans, secrets, publicBasis, publicDefault] = await Promise.all([
    readCatalogModels(config),
    readOpenPrices(config),
    readRouting(config),
    readHealthRows(config),
    priceContext(config),
    readProfileRow(config),
    readLegacyDefaultProvider(config),
    getServiceClient(config).from('billing_plans').select('id, slug, name, localized, pricing_group, limits, ai_allowance, is_active'),
    loadProviderSecrets(config),
    publicConversationBasis(config),
    effectivePlatformDefault(config).catch(() => null),
  ]);
  if (plans.error) throw new Error(`billing_plans_read_failed: ${plans.error.message}`);
  // A rate or a multiplier that could not be read is not one that is missing:
  // the screen asks for a new one only then.
  if (!pc.fxUsdToIrr || !pc.multiplier) {
    const sb = getServiceClient(config);
    for (const { error } of await Promise.all([
      sb.from('ai_exchange_rates').select('id').limit(1), sb.from('ai_sell_policies').select('id').limit(1),
    ])) if (error) throw new Error(`price_context_read_failed: ${error.message}`);
  }
  let aiBillingMode: string | null = null;
  try {
    aiBillingMode = await getBillingMode(config);
  } catch {
    aiBillingMode = null;
  }
  const secretRows = secrets.status === 'ok' ? secrets.rows : [];
  const snap: CatalogSnapshot = {
    status: 'ok',
    providers: new Map(secretRows.map((p) => [p.provider, p])),
    models: new Map(models.map((m) => [modelKey(m.provider, m.model_key), m])),
    prices,
    routing,
    health: new Map(healthRows.map((h) => [modelKey(h.provider, h.model_key), h])),
  };
  const providerView = new Map(providers.map((p) => [p.provider, p]));
  const chainIndex = new Map((routing?.chain ?? []).map((r, i) => [modelKey(r.provider, r.model), i]));

  const modelRows = models.map((m) => {
    const key = modelKey(m.provider, m.model_key);
    const price = prices.get(key) ?? null;
    const suggestion = suggestedModel(m.provider, m.model_key);
    const kind = modelKindOf(m.provider, m.model_key);
    const usd = price ? conversationCostUsd({ input: price.input, output: price.output }, profile.profile) : null;
    const irr = price ? conversationCostIrr({ price: { input: price.input, output: price.output }, fxUsdToIrr: pc.fxUsdToIrr, multiplier: pc.multiplier, profile: profile.profile }) : null;
    const synced = providerView.get(m.provider)?.modelsSyncedAt ?? null;
    const notListed = !!synced && (!m.provider_seen_at || Date.parse(m.provider_seen_at) < Date.parse(synced)) && m.source !== 'manual';
    return {
      provider: m.provider,
      model: m.model_key,
      displayName: m.display_name ?? suggestion?.displayName ?? null,
      kind,
      lifecycle: lifecycleOf(m),
      storedLifecycle: m.lifecycle,
      retiresAt: suggestion?.retiresAt ?? null,
      replacement: suggestion?.replacement ?? null,
      selectable: m.selectable,
      workspaceSelectable: m.workspace_selectable,
      capabilities: m.capabilities,
      source: m.source,
      notListedByProvider: notListed,
      health: healthVerdict(snap, { provider: m.provider, model: m.model_key }),
      chainPosition: chainIndex.has(key) ? chainIndex.get(key)! : null,
      price: price
        ? { rateCardId: price.rateCardId, version: price.version, effectiveFrom: price.effectiveFrom, input: price.input, output: price.output, cachedInput: price.cachedInput, embedding: price.embedding }
        : null,
      priced: isPriced(price, kind),
      suggestedPrice: suggestion?.price ?? null,
      perConversation: { usd, irr, customer: inCurrency(irr, pc) },
      customerPer1M: {
        input: inCurrency(perMillionIrr(price?.input, pc.fxUsdToIrr, pc.multiplier), pc),
        output: inCurrency(perMillionIrr(price?.output, pc.fxUsdToIrr, pc.multiplier), pc),
      },
    };
  });
  // Cheapest conversation first (the same formula customers are charged
  // by); unpriced models last, then by provider and id.
  modelRows.sort((a, b) => {
    const ua = a.perConversation.usd === null ? Infinity : Number(a.perConversation.usd);
    const ub = b.perConversation.usd === null ? Infinity : Number(b.perConversation.usd);
    if (ua !== ub) return ua - ub;
    return a.provider === b.provider ? a.model.localeCompare(b.model) : a.provider.localeCompare(b.provider);
  });

  const planRows = ((plans.data ?? []) as Array<Record<string, unknown>>)
    .filter((p) => p.pricing_group === 'human_ai' && p.is_active !== false)
    .map((p) => {
      const loc = (p.localized ?? {}) as Record<string, { name?: string } | undefined>;
      return {
        slug: String(p.slug ?? ''),
        name: String(p.name ?? ''),
        localizedNames: Object.fromEntries(Object.entries(loc).map(([k, v]) => [k, v?.name ?? null])),
        aiCreditIrr: planAiAllowance(p as { ai_allowance?: Record<string, unknown>; limits?: Record<string, unknown> }),
      };
    });

  res.json({
    edition: pc.edition,
    currency: pc.currency,
    // The wallet's internal scale; the International screen never shows it.
    fxUsdToIrr: pc.fxUsdToIrr,
    walletRate: pc.currency === 'IRR' ? null : pc.walletRate,
    multiplier: pc.multiplier,
    priceComplete: !!pc.fxUsdToIrr && !!pc.multiplier && (pc.currency === 'IRR' || !!pc.walletRate),
    aiBillingMode,
    encryptionAvailable: isPluginCryptoConfigured(config.pluginSecretsMasterKey),
    runtimeConfigured: isAiRuntimeConfigured(config),
    // The profile every customer figure uses now (input_tokens,
    // output_tokens; `measured` says whether it is the saved measurement),
    // the saved measurement if any, the switch and the minimum a
    // measurement needs.
    profile: {
      ...profile.profile,
      measured: profile.measured,
      assumed: { ...DEFAULT_CONVERSATION_PROFILE },
      saved: profile.stored
        ? {
          input_tokens: profile.stored.input_tokens,
          output_tokens: profile.stored.output_tokens,
          sampleSize: profile.stored.sample_size,
          workspaces: profile.stored.workspaces,
          windowDays: profile.stored.window_days,
          measuredAt: profile.stored.measured_at,
          qualifies: storedProfileQualifies(profile.stored),
        }
        : null,
      windowDays: profile.stored?.window_days ?? null,
      measuredAt: profile.stored?.measured_at ?? null,
      sampleSize: profile.stored?.sample_size ?? null,
      usedForPublicPrices: profile.switchOn,
      minimum: { ...PROFILE_MIN_SAMPLE },
    },
    // What the WEBSITE counts "≈ N conversations" with now: the effective
    // platform default at the profile in use and the GLOBAL multiplier
    // (AI_CONVERSATION_COST_IRR when an input is missing), and the model it
    // follows. The billing page counts the same way at the workspace's own
    // multiplier and model (conversationPricing.ts).
    publicBasis: {
      costIrr: publicBasis.costIrr,
      customer: inCurrency(publicBasis.costIrr, pc),
      followsModel: publicBasis.modelDisplayName !== null,
      model: publicDefault ? { provider: publicDefault.provider, model: publicDefault.model, displayName: publicDefault.displayName } : null,
    },
    providers: CATALOG_PROVIDERS.map((meta) => ({
      id: meta.id,
      label: meta.label,
      requiresBaseUrl: meta.requiresBaseUrl,
      embeddings: meta.embeddings,
      takesOrgId: meta.orgId,
      keyOptional: meta.keyOptional,
      json: meta.json,
      tools: meta.tools,
      ...(providerView.get(meta.id) ?? {
        provider: meta.id, enabled: false, secretSet: false, fingerprint: null, keyUnreadable: false,
        baseUrl: null, orgId: null, options: {}, lastTest: null, modelsSyncedAt: null, updatedAt: null, updatedBy: null,
      }),
      usable: providerUsable(snap.providers.get(meta.id)),
    })),
    models: modelRows,
    routing,
    health: healthRows.map((h) => ({
      provider: h.provider, model: h.model_key, state: h.state, failureClass: h.failure_class,
      cooldownUntil: h.cooldown_until, consecutiveFailures: h.consecutive_failures,
      lastError: h.last_error ? redactSecrets(h.last_error) : null, lastFailureAt: h.last_failure_at,
      lastSuccessAt: h.last_success_at, updatedAt: h.updated_at,
    })),
    // The legacy row, without its key: what "Move the current key here" would import.
    legacy: legacy ? { provider: legacy.provider, model: legacy.model, imported: !!providerView.get(legacy.provider)?.secretSet } : null,
    humanAiPlans: planRows,
  });
}));

// ─── Providers ───────────────────────────────────────────────────────────

adminAiModelsRouter.put('/providers/:provider', route(async (req, res) => {
  const config = cfg(req);
  const body = (req.body ?? {}) as Record<string, unknown>;
  const result = await saveProvider(config, req.params.provider, {
    enabled: body.enabled, apiKey: body.apiKey, baseUrl: body.baseUrl, orgId: body.orgId,
  }, actorOf(req));
  if ('error' in result) return res.status(result.status).json({ error: result.error, ...(result.field ? { field: result.field } : {}) });
  // A provider's key or switch decides whether the AI is ready, a widget input.
  publishCacheInvalidation(['all']);
  const providers = await listProvidersForAdmin(config);
  return res.json({ success: true, changed: result.changed, provider: providers.find((p) => p.provider === req.params.provider) ?? null });
}));

adminAiModelsRouter.delete('/providers/:provider/key', route(async (req, res) => {
  const config = cfg(req);
  const result = await removeProviderKey(config, req.params.provider, actorOf(req));
  if ('error' in result) return res.status(result.status).json({ error: result.error });
  publishCacheInvalidation(['all']);
  return res.json({ success: true });
}));

async function providerRowOr404(config: ServerConfig, provider: string, res: Response): Promise<ProviderSecretRow | null> {
  if (!isCatalogProvider(provider)) {
    res.status(400).json({ error: 'unknown_provider' });
    return null;
  }
  const loaded = await loadProviderSecrets(config);
  if (loaded.status === 'missing') throw new AiMigrationRequiredError();
  if (loaded.status === 'error') {
    res.status(500).json({ error: 'storage_error' });
    return null;
  }
  const row = loaded.rows.find((p) => p.provider === provider);
  if (!row || (!row.apiKey && !catalogProvider(provider)?.keyOptional)) {
    res.status(422).json({ error: row?.keyState === 'unreadable' ? 'key_unreadable' : 'key_missing' });
    return null;
  }
  return row;
}

/** The model a provider test uses: the one asked for, else its first chain model, else its first enabled one. */
async function testModelFor(config: ServerConfig, provider: string, asked: unknown): Promise<string | null> {
  if (isValidModelId(asked)) return asked;
  const routing = await readRouting(config);
  const inChain = routing?.chain.find((r) => r.provider === provider);
  if (inChain) return inChain.model;
  const models = await readCatalogModels(config);
  return models.find((m) => m.provider === provider && m.selectable)?.model_key
    ?? models.find((m) => m.provider === provider && modelKindOf(m.provider, m.model_key) !== 'embedding' && lifecycleOf(m) !== 'retired')?.model_key
    ?? null;
}

adminAiModelsRouter.post('/providers/:provider/test', route(async (req, res) => {
  const config = cfg(req);
  const row = await providerRowOr404(config, req.params.provider, res);
  if (!row) return;
  const model = await testModelFor(config, row.provider, (req.body ?? {}).model);
  if (!model) return res.status(422).json({ error: 'model_required' });
  try {
    const result = await runtimeTestConnection(config, providerAiConfig(row, model));
    const error = result.success ? null : redactSecrets(result.error || 'test_failed').slice(0, 500);
    await recordProviderTest(config, row.provider, { ok: result.success, error, latencyMs: result.latencyMs });
    return res.json({ ok: result.success, model, latencyMs: result.latencyMs, error });
  } catch (err) {
    const failure = runtimeFailure(err);
    await recordProviderTest(config, row.provider, { ok: false, error: `[${failure.code}] ${failure.message}` });
    return res.json({ ok: false, model, error: failure.message, code: failure.code });
  }
}));

adminAiModelsRouter.post('/providers/:provider/sync', route(async (req, res) => {
  const config = cfg(req);
  const row = await providerRowOr404(config, req.params.provider, res);
  if (!row) return;
  const result = await syncProviderModels(config, row);
  if ('error' in result) return res.status(result.status).json({ error: result.error, ...(result.message ? { message: result.message } : {}) });
  return res.json({ success: true, listed: result.listed, added: result.added, missingFromChain: result.missingFromChain });
}));

// ─── Models ──────────────────────────────────────────────────────────────

adminAiModelsRouter.post('/models/import-suggestions', route(async (req, res) => {
  const config = cfg(req);
  await requireCatalog(config);
  const provider = (req.body ?? {}).provider;
  const result = await importSuggestions(config, provider === undefined || provider === null ? null : String(provider), actorOf(req));
  return answer(res, result, (r) => ({ success: true, added: r.added }));
}));

adminAiModelsRouter.put('/models/:provider/:model', route(async (req, res) => {
  const config = cfg(req);
  await requireCatalog(config);
  const body = (req.body ?? {}) as Record<string, unknown>;
  const result = await saveModel(config, req.params.provider, paramModel(req), {
    displayName: body.displayName, selectable: body.selectable, workspaceSelectable: body.workspaceSelectable,
    lifecycle: body.lifecycle, capabilities: body.capabilities, create: body.create,
  }, actorOf(req));
  return answer(res, result, (r) => ({ success: true, changed: r.changed }));
}));

adminAiModelsRouter.post('/models/:provider/:model/price', route(async (req, res) => {
  const config = cfg(req);
  await requireCatalog(config);
  const body = (req.body ?? {}) as Record<string, unknown>;
  const result = await publishModelPrice(config, req.params.provider, paramModel(req), {
    input: body.input, output: body.output, cachedInput: body.cachedInput, embedding: body.embedding, notes: body.notes,
  }, actorOf(req));
  return answer(res, result, (r) => ({ success: true, rateCardId: r.rateCardId }));
}));

adminAiModelsRouter.post('/models/:provider/:model/test', route(async (req, res) => {
  const config = cfg(req);
  const model = paramModel(req);
  if (!isValidModelId(model)) return res.status(400).json({ error: 'invalid_model' });
  const row = await providerRowOr404(config, req.params.provider, res);
  if (!row) return;
  try {
    const result = await runtimeTestConnection(config, providerAiConfig(row, model));
    return res.json({ ok: result.success, model, latencyMs: result.latencyMs, error: result.success ? null : redactSecrets(result.error || 'test_failed').slice(0, 500) });
  } catch (err) {
    const failure = runtimeFailure(err);
    return res.json({ ok: false, model, error: failure.message, code: failure.code });
  }
}));

// ─── Routing ─────────────────────────────────────────────────────────────

adminAiModelsRouter.put('/routing', route(async (req, res) => {
  const config = cfg(req);
  await requireCatalog(config);
  const result = await saveRouting(config, req.body, actorOf(req));
  return answer(res, result, (r) => ({ success: true, routing: r.routing, legacyMirror: r.legacyMirror }));
}));

adminAiModelsRouter.post('/routing/test', route(async (req, res) => {
  const config = cfg(req);
  const loaded = await loadProviderSecrets(config);
  if (loaded.status === 'missing') throw new AiMigrationRequiredError();
  if (loaded.status === 'error') return res.status(500).json({ error: 'storage_error' });
  let chain: RouteRef[];
  if (req.body && Array.isArray((req.body as { chain?: unknown }).chain)) {
    const parsed = parseRoutingInput(req.body);
    if ('problem' in parsed) return res.status(400).json({ error: parsed.problem.code, ...('field' in parsed.problem ? { field: parsed.problem.field } : {}) });
    chain = parsed.value.chain;
  } else {
    chain = (await readRouting(config))?.chain ?? [];
  }
  if (!chain.length) return res.status(422).json({ error: 'chain_empty' });
  const byProvider = new Map(loaded.rows.map((p) => [p.provider, p]));
  const results = [];
  for (const ref of chain) {
    const row = byProvider.get(ref.provider);
    if (!providerUsable(row)) {
      results.push({ ...ref, ok: false, error: 'provider_not_enabled' });
      continue;
    }
    try {
      const r = await runtimeTestConnection(config, providerAiConfig(row!, ref.model));
      results.push({ ...ref, ok: r.success, latencyMs: r.latencyMs, error: r.success ? null : redactSecrets(r.error || 'test_failed').slice(0, 500) });
    } catch (err) {
      const failure = runtimeFailure(err);
      results.push({ ...ref, ok: false, error: failure.message, code: failure.code });
    }
  }
  return res.json({ results });
}));

// ─── Health ──────────────────────────────────────────────────────────────

adminAiModelsRouter.post('/health/clear', route(async (req, res) => {
  const config = cfg(req);
  const body = (req.body ?? {}) as Record<string, unknown>;
  const result = await clearHealth(config, { provider: body.provider, model: body.model }, actorOf(req));
  return answer(res, result, (r) => ({ success: true, cleared: r.cleared }));
}));

// ─── Legacy import ───────────────────────────────────────────────────────

/**
 * "Move the current key here": the legacy key encrypted into its provider's
 * row (turned on); its model added to the catalog and, when it has an open
 * price, enabled and put at the head of the chain (no price, no route: the
 * answer then says price_required for that part). The plaintext copy is
 * left as it is.
 */
adminAiModelsRouter.post('/import-legacy', route(async (req, res) => {
  const config = cfg(req);
  await requireCatalog(config);
  const actor = actorOf(req);
  const imported = await importLegacyKey(config, actor);
  if ('error' in imported) return res.status(imported.status).json({ error: imported.error });
  publishCacheInvalidation(['all']);
  const { provider, model } = imported.legacy;
  if (!model || !isValidModelId(model)) return res.json({ success: true, provider, model: null, chained: false, reason: 'model_missing' });

  // Nothing is turned on before the whole move is known to stand: the head
  // first (retired, by its row or its announced shutdown day, even when
  // already enabled; no open price; no room in the chain), then each of the
  // legacy row's same-provider fallback_models (PR 1), which never stop the
  // head from chaining. Only the models that end up in the saved chain stay
  // turned on: on a final refusal, every model this request turned on is
  // turned off again (one that was on before keeps its state).
  const [catalogRows, prices, routing] = await Promise.all([readCatalogModels(config), readOpenPrices(config), readRouting(config)]);
  const rowOf = (id: string) => catalogRows.find((m) => m.provider === provider && m.model_key === id);
  const problemOf = (id: string): string | null => {
    const lifecycle = lifecycleOf(rowOf(id) ?? {
      provider, model_key: id, display_name: null, is_active: true, lifecycle: 'active', selectable: false,
      workspace_selectable: false, capabilities: {}, source: 'manual', provider_seen_at: null,
    });
    if (lifecycle === 'retired') return 'model_retired';
    if (!isPriced(prices.get(modelKey(provider, id)))) return 'price_required';
    return null;
  };
  const rest = (routing?.chain ?? []).filter((r) => !(r.provider === provider && r.model === model));
  const lengthWith = (ids: string[]) => 1 + ids.length + rest.filter((r) => !(r.provider === provider && ids.includes(r.model))).length;
  const notChained = (reason: string, field?: string, skipped: Array<{ model: string; reason: string }> = []) =>
    res.json({ success: true, provider, model, chained: false, reason, ...(field ? { field } : {}), fallbacks: [], skipped });

  const headProblem = problemOf(model) ?? (lengthWith([]) > ROUTING_LIMITS.maxChain ? 'chain_too_long' : null);
  if (headProblem) return notChained(headProblem);

  const skipped: Array<{ model: string; reason: string }> = [];
  const chosen: string[] = [];
  for (const id of parseFallbackModels(imported.legacy.fallbackModels, model)) {
    const problem = problemOf(id);
    if (problem) skipped.push({ model: id, reason: problem });
    else if (lengthWith([...chosen, id]) > ROUTING_LIMITS.maxChain) skipped.push({ model: id, reason: 'chain_too_long' });
    else chosen.push(id);
  }

  /** Models this request turned on (they were off or not in the catalog). */
  const turnedOn = new Set<string>();
  /** In the catalog and enabled; the refusal (price_incomplete, …) when it cannot be. */
  const enable = async (id: string): Promise<string | null> => {
    const before = rowOf(id);
    if (!before) {
      const created = await saveModel(config, provider, id, { create: true }, actor);
      if ('error' in created) return created.error;
    }
    if (before?.selectable) return null;
    const enabled = await saveModel(config, provider, id, { selectable: true }, actor);
    if ('error' in enabled) return enabled.error;
    turnedOn.add(id);
    return null;
  };
  /** Turned off again (saveModel publishes, like every catalog write). */
  const turnedOff = new Set<string>();
  const turnOff = async (ids: Iterable<string>) => {
    for (const id of [...ids]) {
      if (!turnedOn.has(id) || turnedOff.has(id)) continue;
      await saveModel(config, provider, id, { selectable: false }, actor);
      turnedOff.add(id);
    }
  };

  const headRefused = await enable(model);
  if (headRefused) return notChained(headRefused);
  const fallbacks: string[] = [];
  for (const id of chosen) {
    const problem = await enable(id);
    if (problem) skipped.push({ model: id, reason: problem });
    else fallbacks.push(id);
  }
  const chainOf = (ids: string[]) => [
    { provider, model }, ...ids.map((id) => ({ provider, model: id })),
    ...rest.filter((r) => !(r.provider === provider && ids.includes(r.model))),
  ];
  const save = (ids: string[]) => saveRouting(config, { chain: chainOf(ids), embedding: routing?.embedding ?? null, failover: routing?.failover }, actor);
  for (;;) {
    const saved = await save(fallbacks);
    if (!('error' in saved)) return res.json({ success: true, provider, model, chained: true, fallbacks, skipped });
    // A refusal is a fallback's only when it names that fallback's place in
    // the chain (chain.1 … chain.<n>): that one is skipped and the rest try
    // again. Anything else (the existing chain, the embedding, the head) is
    // reported as it is, blaming no fallback, and nothing stays turned on.
    const at = /^chain\.(\d+)$/.exec(saved.field ?? '');
    const i = at ? Number(at[1]) : 0;
    if (i >= 1 && i <= fallbacks.length) {
      const [id] = fallbacks.splice(i - 1, 1);
      skipped.push({ model: id, reason: saved.error });
      await turnOff([id]);
      continue;
    }
    await turnOff(turnedOn);
    return notChained(saved.error, saved.field, skipped);
  }
}));

/**
 * "Remove the earlier plaintext key": the explicit step after the move. The
 * screen warns that the workers that cannot decrypt the platform's keys then
 * have no AI. Audited; whether the AI is ready is a widget input, so 'all'.
 */
adminAiModelsRouter.post('/legacy/remove-key', route(async (req, res) => {
  const config = cfg(req);
  await requireCatalog(config);
  const result = await removeLegacyPlaintextKey(config, actorOf(req));
  if ('error' in result) return res.status(result.status).json({ error: result.error });
  publishCacheInvalidation(['all']);
  return res.json({ success: true, provider: result.provider });
}));

// ─── Token profile (PR 4) ────────────────────────────────────────────────

/** How old the window a "Save" names may be (the preview the Super Admin read). */
const SAVE_WINDOW_MAX_AGE_MS = 24 * 60 * 60 * 1000;
/** Clock skew allowed between the preview's end and this server. */
const SAVE_WINDOW_SKEW_MS = 5 * 60 * 1000;

/** The window end a save names: an ISO time (as the preview's `to`) in the last 24 h (not in the future), else null. */
function saveWindowEnd(value: unknown, now = Date.now()): Date | null {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/.test(value)) return null;
  const at = Date.parse(value);
  if (!Number.isFinite(at)) return null;
  if (at > now + SAVE_WINDOW_SKEW_MS || at < now - SAVE_WINDOW_MAX_AGE_MS) return null;
  return new Date(at);
}

/** The figures the Super Admin saw, as the save sends them back; null when malformed. */
function expectedFigures(value: unknown): { input_tokens: number; output_tokens: number; sample_size: number } | null {
  const r = value as Record<string, unknown> | null;
  if (!r || typeof r !== 'object') return null;
  const int = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null);
  const input = int(r.input_tokens);
  const output = int(r.output_tokens);
  const sample = int(r.sample_size);
  if (input === null || output === null || sample === null) return null;
  return { input_tokens: input, output_tokens: output, sample_size: sample };
}

/**
 * Measures the token profile of a conversation over 30 days of agent_turn
 * usage. Without `confirm: true` it only reports, with the sample size, the
 * workspaces and `problem` (why it could not be saved: no_sample,
 * sample_too_small, too_few_workspaces, workspace_dominates; null when it
 * can). With it, the save names what the Super Admin saw: `to`, the end of
 * that window (in the last 24 h), and `expect` ({ input_tokens,
 * output_tokens, sample_size } as shown); the server measures that same
 * window again and saves only when the figures are the same (else 409
 * measurement_changed with the new figures) and the sample meets
 * PROFILE_MIN_SAMPLE (else 422 with its problem). Audited. The switch keeps
 * its state.
 */
adminAiModelsRouter.post('/profile/measure', route(async (req, res) => {
  const config = cfg(req);
  const body = (req.body ?? {}) as Record<string, unknown>;
  const confirm = body.confirm === true;
  let windowEnd: Date | undefined;
  let expect: ReturnType<typeof expectedFigures> = null;
  if (confirm) {
    windowEnd = saveWindowEnd(body.to) ?? undefined;
    expect = expectedFigures(body.expect);
    if (!windowEnd || !expect) return res.status(400).json({ error: 'measurement_required' });
  }
  let measurement;
  try {
    measurement = await measureConversationProfile(config, windowEnd ? { now: windowEnd } : {});
  } catch (err) {
    console.error('[admin-ai-models] profile measure:', redactSecrets(err instanceof Error ? err.message : String(err)));
    return res.status(500).json({ error: 'measure_failed' });
  }
  const problem = profileSampleProblem(measurement);
  if (!confirm) return res.json({ measurement, problem, saved: false });
  if (expect && (expect.input_tokens !== measurement.input_tokens
    || expect.output_tokens !== measurement.output_tokens
    || expect.sample_size !== measurement.sample_size)) {
    return res.status(409).json({ error: 'measurement_changed', measurement, problem });
  }
  const saved = await saveMeasuredProfile(config, measurement, actorOf(req));
  if ('error' in saved) return res.status(saved.status).json({ error: saved.error, measurement, problem });
  return res.json({ measurement, problem: null, saved: true, profile: saved.profile });
}));

adminAiModelsRouter.put('/profile/public-prices', route(async (req, res) => {
  const config = cfg(req);
  const result = await setPublicPricesSwitch(config, (req.body ?? {}).enabled, actorOf(req));
  if ('error' in result) return res.status(result.status).json({ error: result.error });
  return res.json({ success: true, profile: result.profile });
}));
