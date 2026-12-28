/**
 * What a visitor's widget asks about the products and the coupon of a message
 * (docs/visitor-widget/P4.md §4), inside widgetRouter. The visitor is the
 * signed cookie's, the conversation must be theirs, and what is read comes
 * from the message as it is stored, never from the request.
 *
 *   POST /api/widget/shop/products        { conversation_id, message_id, locale }
 *   POST /api/widget/shop/cart/authorize  { conversation_id, message_id, product_id }
 *   POST /api/widget/shop/coupon          { conversation_id, message_id, language }
 *
 * No answer may be kept by anybody: prices, an authorization and a code are
 * true only when they are asked. A failure is logged by its reason alone.
 */
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import type { ServerConfig } from '../config.js';
import { serverConfigOf } from '../lib/workspaceAuth.js';
import { getServiceClient, type ServiceClient } from '../supabase.js';
import { cartAuthorizationFor } from '../services/commerce/cartAuthorization.js';
import { readInstallationSecret } from '../services/commerce/credentials.js';
import { answerLanguage } from '../services/widget/answerLanguage.js';
import { getWorkspaceWidgetSnapshot } from '../services/widget/configSnapshot.js';
import { resolveWidgetCapability } from '../services/widget/entitlements.js';
import { enforceOrigin, enforceWidgetToken, getRequestOrigin, resolveWorkspaceId, verifyConversationOwnership, widgetRateLimit } from '../services/widget/security.js';
import { cartMayBeTried, readShopStore, ShopPlanUnreadableError, shopProductCards, ShopStoreUnavailableError } from '../services/widget/shop/cards.js';
import { visitorCoupon } from '../services/widget/shop/coupon.js';
import { visitorShopParts } from '../services/widget/shop/publicShop.js';
import { readVisitorCookie } from '../services/widget/visitorIdentity.js';
import { readShopMeta, SHOP_PRODUCT_ID, SHOP_SWITCHES, type ShopCouponAnswer, type ShopMeta, type ShopParts, type ShopProductsAnswer } from '../../shared/widgetShop.js';
import { isVisitorVisibleMessageMeta } from './widgetAttachments.js';

export const widgetShopRouter = Router();
widgetShopRouter.use(enforceWidgetToken);
widgetShopRouter.use(enforceOrigin);

const uuid = z.string().uuid().transform((v) => v.toLowerCase());
const place = z.object({ workspace_id: z.string().max(64).optional(), conversation_id: uuid, message_id: uuid });
const productsBody = place.extend({ locale: z.string().max(35).optional() });
const authorizeBody = place.extend({ product_id: z.string().regex(SHOP_PRODUCT_ID) });
const couponBody = place.extend({ language: z.string().max(35).optional() });

interface Asked { config: ServerConfig; sb: ServiceClient; workspaceId: string; conversationId: string; meta: ShopMeta; page: string | null }
type Answer = { status: number; body: object };

const NOT_FOUND: Answer = { status: 404, body: { error: 'not_found' } };
const PLAN_UNREADABLE: Answer = { status: 503, body: { error: 'entitlements_unavailable', retryable: true } };
/** With a `code`: a 403 without one makes the widget renew its session and ask again (runtime.js, fetchWith). */
const CART_UNAVAILABLE: Answer = { status: 403, body: { error: 'cart_unavailable', code: 'cart_unavailable' } };
const EMPTY: ShopProductsAnswer = { products: [], cart: false };

/** What that message of the visitor's own conversation names; null when they may not read it, or there is no such message. */
async function readMessageShop(config: ServerConfig, sb: ServiceClient, req: Request, workspaceId: string, body: z.infer<typeof place>): Promise<ShopMeta | null> {
  const owned = await verifyConversationOwnership(config, body.conversation_id, workspaceId, null, null, req);
  if (owned.failed) throw new Error('reading the conversation failed');
  if (!owned.valid) return null;
  const { data, error } = await sb.from('conversation_messages').select('metadata')
    .eq('id', body.message_id).eq('conversation_id', body.conversation_id).maybeSingle();
  if (error) throw new Error(`reading the message: ${error.message}`);
  const metadata = (data as { metadata?: unknown } | null)?.metadata;
  return isVisitorVisibleMessageMeta(metadata) ? readShopMeta(metadata) : null;
}

/** Runs it for the signed visitor's own message; what it throws is a failure nobody caused. */
async function answer<B extends z.infer<typeof place>>(
  req: Request, res: Response, schema: z.ZodType<B, z.ZodTypeDef, unknown>, work: (asked: Asked, body: B) => Promise<Answer>,
): Promise<void> {
  res.setHeader('Cache-Control', 'no-store');
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: 'invalid_request' }); return; }
  const workspaceId = resolveWorkspaceId(req, res, parsed.data.workspace_id);
  if (!workspaceId) { if (!res.headersSent) res.status(400).json({ error: 'workspace_id required' }); return; }
  if (!readVisitorCookie(req, workspaceId)?.v) { res.status(401).json({ error: 'visitor_unknown' }); return; }
  const config = serverConfigOf(req);
  try {
    const sb = getServiceClient(config);
    const meta = await readMessageShop(config, sb, req, workspaceId, parsed.data);
    const out = meta
      ? await work({ config, sb, workspaceId, conversationId: parsed.data.conversation_id, meta, page: getRequestOrigin(req) }, parsed.data)
      : NOT_FOUND;
    res.status(out.status).json(out.body);
  } catch (err) {
    if (err instanceof ShopPlanUnreadableError) { res.status(PLAN_UNREADABLE.status).json(PLAN_UNREADABLE.body); return; }
    if (err instanceof ShopStoreUnavailableError) { res.status(503).json({ error: 'store_unavailable', retryable: true }); return; }
    console.error('[widget-shop]', err instanceof Error ? err.message : err);
    if (!res.headersSent) res.status(500).json({ error: 'internal_error' });
  }
}

/** Shopping as it is on for visitors. A part that is off because the plan could not be read is no "off". */
async function shopNow({ config, workspaceId }: Asked, part: keyof ShopParts) {
  const snap = await getWorkspaceWidgetSnapshot(config, workspaceId);
  const parts = visitorShopParts(snap.entitlements, snap.settings);
  if (!parts[part] && (snap.widgetRowUnreadable || !snap.entitlements || snap.entitlements.degraded)) throw new ShopPlanUnreadableError();
  return { snap, parts };
}

widgetShopRouter.post('/products', widgetRateLimit('shop'), (req, res) => answer(req, res, productsBody, async (asked, body) => {
  if (!asked.meta.products) return NOT_FOUND;
  const { parts } = await shopNow(asked, 'products');
  if (!parts.products) return { status: 200, body: EMPTY };
  const { connection_id: connectionId, items } = asked.meta.products;
  const store = await readShopStore(asked.config, asked.workspaceId, connectionId);
  if (!store) return { status: 200, body: EMPTY };
  const products = await shopProductCards(asked.config, asked.workspaceId, store, items.map((item) => item.id), { locale: body.locale, conversationId: asked.conversationId });
  return { status: 200, body: { products, cart: parts.cart && products.length > 0 && cartMayBeTried(store, asked.page) } satisfies ShopProductsAnswer };
}));

/** The cart's keys and switches, read now: an authorization is never given by what was true a minute ago. */
async function cartIsOn({ config, sb, workspaceId }: Asked): Promise<boolean> {
  const { data, error } = await sb.from('widget_settings').select('*').eq('workspace_id', workspaceId).maybeSingle();
  if (error) throw new Error(`reading the widget's settings: ${error.message}`);
  const keys = ['chat', SHOP_SWITCHES.products.planKey, SHOP_SWITCHES.cart.planKey] as const;
  let unreadable = false;
  const given = await Promise.all(keys.map((key) => resolveWidgetCapability(config, workspaceId, key, () => { unreadable = true; })));
  if (unreadable) throw new ShopPlanUnreadableError();
  const features = Object.fromEntries(keys.map((key, i) => [key, given[i]]));
  return features.chat && visitorShopParts({ features }, (data ?? {}) as Record<string, unknown>).cart;
}

widgetShopRouter.post('/cart/authorize', widgetRateLimit('shop_cart'), (req, res) => answer(req, res, authorizeBody, async (asked, body) => {
  if (!asked.meta.products?.items.some((item) => item.id === body.product_id) || !(await cartIsOn(asked))) return CART_UNAVAILABLE;
  const store = await readShopStore(asked.config, asked.workspaceId, asked.meta.products.connection_id);
  if (!store || !cartMayBeTried(store, asked.page)) return CART_UNAVAILABLE;
  const secret = await readInstallationSecret(asked.config, store.connection.installation_id);
  return secret ? { status: 200, body: cartAuthorizationFor(store.connection, body.product_id, secret) } : CART_UNAVAILABLE;
}));

widgetShopRouter.post('/coupon', widgetRateLimit('shop'), (req, res) => answer(req, res, couponBody, async (asked, body) => {
  const couponId = asked.meta.coupon?.id;
  if (!couponId) return NOT_FOUND;
  const { parts, snap } = await shopNow(asked, 'coupons');
  const out: ShopCouponAnswer = parts.coupons
    ? await visitorCoupon(asked.config, asked.sb, asked.workspaceId, couponId, asked.page, async () => (await answerLanguage(asked.config, req, snap, body.language)).id)
    : { state: 'ended' };
  return { status: 200, body: out };
}));
