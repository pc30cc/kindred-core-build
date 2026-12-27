/**
 * The coupons a workspace offers in its chat widget (plan key
 * `widget_coupons`, migration 451; docs/visitor-widget/P4.md §4.5).
 *
 *   GET    /api/widget-coupons/:workspaceId           { coupons, allowed, stores }
 *   POST   /api/widget-coupons/:workspaceId           201 { coupon }
 *   GET    /api/widget-coupons/:workspaceId/sendable  { coupons }   who may use the Inbox: what a visitor could use now
 *   PATCH  /api/widget-coupons/:workspaceId/:id       { coupon }    over the version the editor saw
 *   DELETE /api/widget-coupons/:workspaceId/:id       204
 *
 * All but /sendable are the owner's and the admins'. A new coupon and one that
 * is turned on need the plan; changing a kept one, turning it off and deleting
 * it do not. Neither the audit log nor a log line ever holds a code.
 */
import express, { type Request, type Response, type Router } from 'express';
import { z } from 'zod';
import type { ServerConfig } from '../config.js';
import { publishCacheInvalidation } from '../lib/cacheBus.js';
import { mayUseInbox } from '../lib/inboxAccess.js';
import { authorizeWorkspaceAccess, serverConfigOf } from '../lib/workspaceAuth.js';
import { recordAudit } from '../services/auditLog.js';
import { isConnectionOn, listWorkspaceConnections } from '../services/commerce/connectionSelection.js';
import { getWorkspaceWidgetSnapshot } from '../services/widget/configSnapshot.js';
import { resolveWidgetCapability } from '../services/widget/entitlements.js';
import { originOf } from '../services/widget/shop/cards.js';
import { COUPON_COLUMNS, couponOf, isCouponsTableMissing, readCoupons } from '../services/widget/shop/coupons.js';
import { visitorShopParts } from '../services/widget/shop/publicShop.js';
import { getServiceClient, type ServiceClient } from '../supabase.js';
import { WIDGET_COUPONS_KEY } from '../../shared/visitorWidgetPlanKeys.js';
import { cleanCouponInput, couponState, SHOP_LIMITS, SHOP_MIGRATION_REQUIRED, type CouponInput, type WorkspaceCoupon } from '../../shared/widgetShop.js';

export const widgetCouponsRouter: Router = express.Router();

const uuid = z.string().uuid().transform((v) => v.toLowerCase());
const version = z.number().int().min(1).max(2_147_483_646);
const NOT_FOUND = { error: 'coupon_not_found' } as const;
const PLAN_UNREADABLE = { error: 'entitlements_unavailable', retryable: true } as const;
/** WHMCS sells services: it has no store page a coupon could be kept to. */
const STORES = new Set(['woocommerce', 'opencart']);

type Row = Record<string, unknown>;
interface Editor { config: ServerConfig; sb: ServiceClient; userId: string; workspaceId: string }

/** The owner or admin asking; else answered. */
async function editor(req: Request, res: Response): Promise<Editor | null> {
  const auth = await authorizeWorkspaceAccess(req, res, req.params.workspaceId, { manage: true });
  if (!auth) return null;
  const config = serverConfigOf(req);
  res.setHeader('Cache-Control', 'no-store');
  return { config, sb: getServiceClient(config), userId: auth.userId, workspaceId: req.params.workspaceId.toLowerCase() };
}

/** A failure nobody caused, by its reason alone. */
function failed(res: Response, err: unknown): void {
  console.error('[widget-coupons] route failed:', err instanceof Error ? err.message : err);
  if (!res.headersSent) res.status(500).json({ error: 'internal_error' });
}

/** Whether the plan has coupons; null when it cannot be read. */
async function planned({ config, workspaceId }: Editor): Promise<boolean | null> {
  let unreadable = false;
  const given = await resolveWidgetCapability(config, workspaceId, WIDGET_COUPONS_KEY, () => { unreadable = true; });
  return given || (unreadable ? null : false);
}

async function refusedByPlan(res: Response, by: Editor): Promise<boolean> {
  const plan = await planned(by);
  if (plan) return false;
  if (plan === null) res.status(503).json(PLAN_UNREADABLE);
  else res.status(403).json({ error: 'plan_upgrade_required', denied: [WIDGET_COUPONS_KEY] });
  return true;
}

async function connectedStores({ config, workspaceId }: Editor): Promise<Array<{ origin: string; name: string }>> {
  const stores = new Map<string, string>();
  for (const row of await listWorkspaceConnections(config, workspaceId)) {
    const origin = originOf(row.approved_origin);
    if (origin && STORES.has(row.provider_type) && isConnectionOn(row) && !stores.has(origin)) stores.set(origin, row.store_name?.trim() || new URL(origin).host);
  }
  return [...stores].map(([origin, name]) => ({ origin, name }));
}

/** The coupon as it may be saved; null once its problem was answered. `kept`: the store it is tied to already. */
async function couponInput(res: Response, by: Editor, input: unknown, kept: string | null): Promise<CouponInput | null> {
  const clean = cleanCouponInput(input);
  if (clean.ok === false) {
    res.status(400).json({ error: 'invalid_coupon', field: clean.field, problem: clean.problem });
    return null;
  }
  const { store_origin: store } = clean.value;
  if (store && store !== kept && !(await connectedStores(by)).some((s) => s.origin === store)) {
    res.status(400).json({ error: 'invalid_coupon', field: 'store_origin', problem: 'invalid' });
    return null;
  }
  return clean.value;
}

async function told(by: Editor, action: string, id: string, before: Row | null, after: WorkspaceCoupon | null): Promise<void> {
  publishCacheInvalidation([`widget:${by.workspaceId}`]);
  const facts = (c: Row | WorkspaceCoupon | null) => c && {
    title: c.title, enabled: c.enabled, store_origin: c.store_origin, starts_at: c.starts_at, ends_at: c.ends_at, version: c.version,
  };
  await recordAudit(by.config, by.sb, {
    user_id: by.userId, workspace_id: by.workspaceId, entity_type: 'widget_coupon', entity_id: id, action: `widget_coupon.${action}`,
    old_value: facts(before), new_value: after && { ...facts(after), ...(before && before.code !== after.code ? { code_changed: true } : {}) },
  });
}

/** Runs it on the coupon the address names; without one, before 451 or on a failure, answers. The row, so that one written by hand can be put right or deleted. */
async function withCoupon(req: Request, res: Response, work: (by: Editor, row: Row, id: string) => Promise<unknown>): Promise<void> {
  const by = await editor(req, res);
  if (!by) return;
  try {
    const id = uuid.safeParse(req.params.id);
    const { data, error } = id.success
      ? await by.sb.from('workspace_coupons').select(COUPON_COLUMNS).eq('workspace_id', by.workspaceId).eq('id', id.data).maybeSingle()
      : { data: null, error: null };
    if (isCouponsTableMissing(error)) { res.status(409).json(SHOP_MIGRATION_REQUIRED); return; }
    if (error) throw new Error(`reading a coupon: ${error.message}`);
    if (data && id.success) await work(by, data as unknown as Row, id.data);
    else res.status(404).json(NOT_FOUND);
  } catch (err) { failed(res, err); }
}

widgetCouponsRouter.get('/:workspaceId', async (req, res) => {
  const by = await editor(req, res);
  if (!by) return;
  try {
    const plan = await planned(by);
    // A plan that cannot be read right now is no plan without coupons.
    if (plan === null) return res.status(503).json(PLAN_UNREADABLE);
    const [coupons, stores] = await Promise.all([readCoupons(by.sb, by.workspaceId), connectedStores(by)]);
    res.json({ coupons, allowed: plan, stores });
  } catch (err) { failed(res, err); }
});

widgetCouponsRouter.get('/:workspaceId/sendable', async (req, res) => {
  const { workspaceId } = req.params;
  const auth = await authorizeWorkspaceAccess(req, res, workspaceId);
  if (!auth) return;
  if (!mayUseInbox(auth)) return res.status(404).json({ error: 'not_found' });
  res.setHeader('Cache-Control', 'no-store');
  const config = serverConfigOf(req);
  try {
    const snap = await getWorkspaceWidgetSnapshot(config, workspaceId);
    const now = Date.now();
    const coupons = visitorShopParts(snap.entitlements, snap.settings).coupons ? await readCoupons(getServiceClient(config), workspaceId.toLowerCase()) : [];
    res.json({ coupons: coupons.filter((c) => couponState(c, now) === 'on').map(({ id, title, code, ends_at, store_origin }) => ({ id, title, code, ends_at, store: store_origin && new URL(store_origin).host })) });
  } catch (err) { failed(res, err); }
});

widgetCouponsRouter.post('/:workspaceId', async (req, res) => {
  const by = await editor(req, res);
  if (!by) return;
  try {
    if (await refusedByPlan(res, by)) return;
    const input = await couponInput(res, by, req.body, null);
    if (!input) return;
    const { data: there, error: uncounted } = await by.sb.from('workspace_coupons').select('id').eq('workspace_id', by.workspaceId).limit(SHOP_LIMITS.coupons);
    if (isCouponsTableMissing(uncounted)) return res.status(409).json(SHOP_MIGRATION_REQUIRED);
    if (uncounted) throw new Error(`counting coupons: ${uncounted.message}`);
    if ((there?.length ?? 0) >= SHOP_LIMITS.coupons) return res.status(409).json({ error: 'coupon_limit' });
    const { data, error } = await by.sb.from('workspace_coupons')
      .insert({ workspace_id: by.workspaceId, ...input, created_by: by.userId, updated_by: by.userId }).select(COUPON_COLUMNS).single();
    const coupon = data && couponOf(data as unknown as Row);
    if (!coupon) throw new Error(`creating a coupon: ${error?.code ?? 'no row'}`);
    await told(by, 'created', coupon.id, null, coupon);
    res.status(201).json({ coupon });
  } catch (err) { failed(res, err); }
});

widgetCouponsRouter.patch('/:workspaceId/:id', (req, res) => withCoupon(req, res, async (by, before, id) => {
  const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Row;
  const seen = version.safeParse(body.version);
  if (!seen.success) return res.status(400).json({ error: 'invalid_request' });
  const conflict = (coupon: WorkspaceCoupon | null) => res.status(409).json({ error: 'version_conflict', coupon });
  if (seen.data !== Number(before.version)) return conflict(couponOf(before));
  // What the body leaves out stays; a stored moment is read as the editor writes one.
  const iso = (v: unknown) => (typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : v);
  const input = await couponInput(res, by, { ...before, starts_at: iso(before.starts_at), ends_at: iso(before.ends_at), ...body }, (before.store_origin as string | null) ?? null);
  if (!input) return;
  if (input.enabled && before.enabled !== true && await refusedByPlan(res, by)) return;
  const { data, error } = await by.sb.from('workspace_coupons')
    .update({ ...input, version: seen.data + 1, updated_by: by.userId, updated_at: new Date().toISOString() })
    .eq('workspace_id', by.workspaceId).eq('id', id).eq('version', seen.data).select(COUPON_COLUMNS).maybeSingle();
  if (error) throw new Error(`changing a coupon: ${error.code ?? 'failed'}`);
  if (!data) {
    // Saved or deleted by somebody else in between.
    const now = (await readCoupons(by.sb, by.workspaceId)).find((c) => c.id === id);
    return now ? conflict(now) : res.status(404).json(NOT_FOUND);
  }
  const coupon = couponOf(data as unknown as Row);
  if (!coupon) throw new Error('changing a coupon: it reads as none');
  await told(by, 'updated', id, before, coupon);
  res.json({ coupon });
}));

widgetCouponsRouter.delete('/:workspaceId/:id', (req, res) => withCoupon(req, res, async (by, before, id) => {
  const { error } = await by.sb.from('workspace_coupons').delete().eq('workspace_id', by.workspaceId).eq('id', id);
  if (error) throw new Error(`deleting a coupon: ${error.message}`);
  await told(by, 'deleted', id, before, null);
  res.status(204).end();
}));
