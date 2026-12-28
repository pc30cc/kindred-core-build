import { internationalBridgeProviders, respokOnlyBridgeProviders, isInternationalBridgeDirectory, isInternationalBridgeProvider, bridgeEgressRoutes, type BridgeRouteState, bridgeDirectoryFilters, bridgeInboxFilters, type BridgeBatchItem, type BridgeInboxCounts, type BridgeInboxSite, type BridgeDirectorySite, type BridgeLiveCampaign, type BridgeLiveFrame, type BridgeLiveStep } from '../../shared/widgetBridge.js';
import { isBridgeProviderSite } from '../../shared/widgetBridgeTargets.js';
import type { BridgePreview } from '../../shared/widgetBridge.js';
import { createBridgeBatch, MAX_BATCH_SITES, reserveRespokVisit } from '../services/widgetBridge/batches.js';
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { requirePlatformAdmin, serverConfigOf } from '../lib/workspaceAuth.js';
import { mutationOrigins } from '../services/platformOrigins.js';
import { directPool } from '../db/index.js';
import { BridgeError, bridgeConfig, bridgePool } from '../services/widgetBridge/config.js';
import { bridgeSiteListSchema, bridgeSettingsSchema, bridgeContactSchema, bridgeMessageSchema, bridgeBatchSchema } from '../services/widgetBridge/validation.js';
import { checkOutboundUrl, isSafeOutboundUrl } from '../../shared/net/hostGuard.js';
import { acceptedBridgeProviders, apiBridgeContact, apiBridgeSettings, apiBridgeSiteLists, storedBridgeProviders, toApiProvider, toStoredProvider, type StoredBridgeAllowedProvider } from '../services/widgetBridge/providerIds.js';

export const adminWidgetBridgeRouter = Router();
type Scope = { appId: string; ownerId: string; workspaceId: string };
const uuid = z.string().uuid();
const columns = 'id,name,url,provider,selectors,enabled,deleting,status,last_error,last_seen_at,ai_replied_at,ai_reply_label,ai_reply_source';
const params = (res: Response) => {
  const scope = res.locals.bridgeScope as Scope;
  return [scope.appId, scope.ownerId, scope.workspaceId];
};
const scoped = 'app_id=$1 AND owner_id=$2 AND workspace_id=$3';
// Use the authenticated server scope, never a client-supplied brand or locale.
const isRespok = (res: Response) => (res.locals.bridgeScope as Scope).appId === 'respok';
const defaultsFor = (res: Response) => isRespok(res) ? internationalBridgeProviders : storedBridgeProviders;
const permitsProvider = (res: Response, id: string) => isRespok(res) ? isInternationalBridgeProvider(id)
  : !respokOnlyBridgeProviders.some(key => key === id);
const permitsDirectory = (res: Response, key: string) => !isRespok(res) || isInternationalBridgeDirectory(key);
/**
 * The panel's https origin for campaign tracking links, or null: the links go
 * as written. Always so for RESPOK, whose messages show the site's own address
 * (owner, 2026-12-28).
 */
function linkBase(req: Request, res: Response): string | null {
  if (isRespok(res)) return null;
  const origin = req.get('origin');
  if (!origin) return null;
  try {
    const url = new URL(origin);
    if (url.protocol !== 'https:' || url.origin !== origin) return null;
    return mutationOrigins(serverConfigOf(req)).includes(origin) ? origin : null;
  } catch { return null; }
}
const handle = (fn: (req: Request, res: Response) => Promise<unknown>) => async (req: Request, res: Response) => {
  try { await fn(req, res); }
  catch (err) {
    // Bridge outages are confined to these endpoints; no raw connection URLs,
    // SQL, cookie state or site response text are returned or logged.
    res.status(err instanceof BridgeError ? err.status : 503).json({
      error: err instanceof BridgeError ? err.code : 'bridge_unavailable',
    });
  }
};

adminWidgetBridgeRouter.use(async (req, res, next) => {
  try {
    const ownerId = await requirePlatformAdmin(req, res);
    if (!ownerId) return;
    const { appId } = bridgeConfig();
    const id = uuid.safeParse(req.query.workspaceId);
    if (!id.success) { res.status(400).json({ error: 'invalid_workspace' }); return; }
    // Only the signed-in Super Admin's OWN workspace. Being platform admin
    // never turns a customer's workspace into a bridge-enabled workspace.
    const { rows } = await directPool().query('SELECT id FROM workspaces WHERE id=$1 AND owner_id=$2', [id.data, ownerId]);
    if (!rows.length) { res.status(403).json({ error: 'bridge_workspace_forbidden' }); return; }
    res.locals.bridgeScope = { appId, ownerId, workspaceId: id.data } satisfies Scope;
    next();
  } catch (err) {
    res.status(err instanceof BridgeError ? err.status : 503).json({ error: err instanceof BridgeError ? err.code : 'bridge_unavailable' });
  }
});

adminWidgetBridgeRouter.get('/settings', handle(async (_req, res) => {
  const { rows } = await bridgePool().query(`SELECT enabled,identity,allowed_providers AS "allowedProviders",round_size AS "roundSize",interval_seconds AS "intervalSeconds" FROM widget_bridge_settings WHERE ${scoped}`, params(res));
  // Provider ids are stored as before and returned as the API's (providerIds.ts).
  const settings = rows[0] || { enabled: false, identity: { name: '', email: '', phone: '' }, allowedProviders: [...defaultsFor(res)], roundSize: 1, intervalSeconds: 30 };
  const allowedProviders = (settings.allowedProviders as string[]).filter(id => permitsProvider(res, id));
  res.json({ settings: apiBridgeSettings({ ...settings, allowedProviders }) });
}));

adminWidgetBridgeRouter.put('/settings', handle(async (req, res) => {
  const parsed = bridgeSettingsSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: 'invalid_settings' }); return; }
  const { enabled, identity, roundSize, intervalSeconds } = parsed.data;
  const allowedProviders = req.body.allowedProviders === undefined ? [...defaultsFor(res)]
    : parsed.data.allowedProviders.filter(id => permitsProvider(res, id));
  if (req.body.allowedProviders !== undefined && allowedProviders.length !== parsed.data.allowedProviders.length) {
    res.status(400).json({ error: 'invalid_settings' }); return;
  }
  // Setting changes fence existing sessions and cancel unsent messages.
  // Dispatching messages are deliberately uncertain: never retry blindly.
  await bridgePool().query(`WITH saved AS (
    INSERT INTO widget_bridge_settings(app_id,owner_id,workspace_id,enabled,identity,allowed_providers,round_size,interval_seconds)
    VALUES($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7,$8) ON CONFLICT(app_id,owner_id,workspace_id)
    DO UPDATE SET enabled=EXCLUDED.enabled,deleting=false,identity=EXCLUDED.identity,allowed_providers=EXCLUDED.allowed_providers,round_size=EXCLUDED.round_size,interval_seconds=EXCLUDED.interval_seconds,updated_at=now() RETURNING *
  ), batches_stopped AS (
    UPDATE widget_bridge_batches SET status='cancelled' WHERE ${scoped} AND status IN ('running','paused') RETURNING id
  ), fenced AS (
    UPDATE widget_bridge_contacts SET generation=generation+1,next_poll_at=now(),status='idle'
    WHERE ${scoped} AND EXISTS(SELECT 1 FROM saved) RETURNING id
  ) UPDATE widget_bridge_messages SET delivery=CASE WHEN delivery='dispatching' THEN 'uncertain' ELSE 'cancelled' END,
    error='settings_changed' WHERE contact_id IN (SELECT id FROM fenced)
    AND delivery IN ('queued','preparing','dispatching')`, [...params(res), enabled, JSON.stringify(identity), JSON.stringify(allowedProviders),roundSize,intervalSeconds]);
  res.json({ settings: apiBridgeSettings({ enabled, identity, allowedProviders, roundSize, intervalSeconds }) });
}));

/**
 * The sending route. Unlike the other settings, changing it stops nothing: a
 * running campaign goes on through the new route from its next site.
 */
adminWidgetBridgeRouter.get('/route', handle(async (_req, res) => {
  const [scope, routes] = await Promise.all([
    bridgePool().query<{ egress_route: BridgeRouteState['route'] }>(`SELECT egress_route FROM widget_bridge_settings WHERE ${scoped}`, params(res)),
    // A worker that has not reported for a minute is not carrying anything.
    bridgePool().query<{ route: 'iran' | 'mac'; available: boolean }>(`SELECT route,available AND checked_at>now()-interval '1 minute' AS available
      FROM widget_bridge_routes WHERE app_id=$1`, [params(res)[0]]),
  ]);
  const available = { iran: false, mac: false };
  for (const row of routes.rows) available[row.route] = row.available === true;
  res.json({ route: scope.rows[0]?.egress_route ?? 'auto', available } satisfies BridgeRouteState);
}));

adminWidgetBridgeRouter.put('/route', handle(async (req, res) => {
  const parsed = z.object({ route: z.enum(bridgeEgressRoutes) }).strict().safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: 'invalid_settings' }); return; }
  const { rowCount } = await bridgePool().query(`UPDATE widget_bridge_settings SET egress_route=$4,updated_at=now() WHERE ${scoped}`,
    [...params(res), parsed.data.route]);
  if (!rowCount) { res.status(409).json({ error: 'invalid_settings' }); return; }
  res.json({ route: parsed.data.route });
}));

adminWidgetBridgeRouter.delete('/settings', handle(async (_req, res) => {
  await bridgePool().query(`WITH stopped AS (
    UPDATE widget_bridge_settings SET enabled=false,deleting=true,identity='{}',updated_at=now()
    WHERE ${scoped} RETURNING *
  ) UPDATE widget_bridge_contacts SET enabled=false,deleting=true,generation=generation+1,
    session_envelope=NULL,status='deleting' WHERE ${scoped} AND EXISTS(SELECT 1 FROM stopped)`, params(res));
  await bridgePool().query(`DELETE FROM widget_bridge_contacts WHERE ${scoped} AND deleting
    AND (lease_until IS NULL OR lease_until<now())`, params(res));
  await bridgePool().query(`DELETE FROM widget_bridge_settings s WHERE ${scoped} AND deleting
    AND NOT EXISTS(SELECT 1 FROM widget_bridge_contacts c WHERE c.app_id=s.app_id AND c.owner_id=s.owner_id AND c.workspace_id=s.workspace_id)`, params(res));
  res.status(202).json({ deleting: true });
}));

// Editing a saved list never starts/stops a conversation or changes an active batch.
adminWidgetBridgeRouter.get('/site-lists', handle(async (_req, res) => {
  const { rows } = await bridgePool().query<{ site_lists: Record<string, unknown> | null }>(`SELECT site_lists FROM widget_bridge_settings WHERE ${scoped} AND NOT deleting`, params(res));
  const lists = apiBridgeSiteLists(rows[0]?.site_lists);
  res.json({ lists: Object.fromEntries(Object.entries(lists).filter(([id]) => id === 'shared' || permitsProvider(res, id))) });
}));
adminWidgetBridgeRouter.put('/site-lists/:provider', handle(async (req, res) => {
  // The list key is the provider's stored id; the API's id and the legacy one both name it.
  const key = z.enum(['shared', ...acceptedBridgeProviders] as const).transform(id => toStoredProvider(id)).safeParse(req.params.provider);
  const body = bridgeSiteListSchema.safeParse(req.body);
  if (!key.success || !body.success || (key.data !== 'shared' && !permitsProvider(res, key.data))) { res.status(400).json({ error: 'invalid_site_list' }); return; }
  const value = { ...body.data, includeShared: key.data === 'shared' ? false : body.data.includeShared };
  // Update only this provider's key; concurrent saves of other lists are preserved.
  const { rows } = await bridgePool().query(`UPDATE widget_bridge_settings SET
    site_lists=jsonb_set(site_lists,ARRAY[$4::text],$5::jsonb,true),updated_at=now()
    WHERE ${scoped} AND NOT deleting RETURNING app_id`, [...params(res),key.data,JSON.stringify(value)]);
  if (!rows.length) { res.status(409).json({ error: 'save_settings_first' }); return; }
  res.json({ list: value });
}));

// Imported directories (widget_bridge_directory_sites): app-wide lists, one per
// widget found on each site. A site's send state is this workspace's own
// contact and messages, joined by URL; reading a list never sends anything.
const directoryKey = z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/);
/** The adapter a directory list sends through, as the API names it; null when there is none. */
function directoryProvider(res: Response, key: string) {
  if (isRespok(res)) return isInternationalBridgeProvider(key) ? key : null;
  return (storedBridgeProviders as readonly string[]).includes(key) && key !== 'custom'
    ? toApiProvider(key as StoredBridgeAllowedProvider) : null;
}
const directoryJoin = `LEFT JOIN widget_bridge_contacts c ON c.app_id=d.app_id AND c.owner_id=$2 AND c.workspace_id=$3 AND c.url=d.url
  LEFT JOIN LATERAL (SELECT m.delivery,COALESCE(m.delivered_at,m.created_at) AS created_at FROM widget_bridge_messages m
    WHERE m.contact_id=c.id AND m.direction='outbound' AND m.delivery<>'cancelled'
    ORDER BY m.created_at DESC,m.id DESC LIMIT 1) o ON true`;

adminWidgetBridgeRouter.get('/directory', handle(async (_req, res) => {
  const { rows } = await bridgePool().query<{ key: string; label: string; total: number; messaged: number; body: string | null }>(`SELECT d.list_key AS key,max(d.list_label) AS label,
    count(*)::int AS total,count(o.delivery)::int AS messaged,count(*) FILTER (WHERE o.delivery='failed')::int AS failed,
    (SELECT body FROM widget_bridge_directory_messages b WHERE b.app_id=$1 AND b.list_key=d.list_key) AS body
    FROM widget_bridge_directory_sites d ${directoryJoin}
    WHERE d.app_id=$1 GROUP BY d.list_key ORDER BY count(*) DESC,d.list_key`, params(res));
  res.json({ lists: rows.filter(row => permitsDirectory(res, row.key)).map(row => ({ ...row, provider: directoryProvider(res, row.key) })) });
}));

adminWidgetBridgeRouter.get('/directory/:key', handle(async (req, res) => {
  const key = directoryKey.refine(id => permitsDirectory(res, id)).safeParse(req.params.key);
  const query = z.object({
    status: z.enum(bridgeDirectoryFilters).default('all'),
    q: z.string().trim().toLowerCase().max(100).regex(/^[a-z0-9.-]*$/).default(''),
    offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
    workspaceId: z.string(),
  }).strict().safeParse(req.query);
  if (!key.success || !query.success) { res.status(400).json({ error: 'invalid_directory' }); return; }
  const { status, q, offset } = query.data;
  const { rows } = await bridgePool().query<BridgeDirectorySite & { matching: number }>(`SELECT d.domain,d.url,d.widgets,c.id AS contact_id,
    o.delivery AS last_delivery,o.created_at AS last_message_at,
    (c.id IS NOT NULL AND EXISTS(SELECT 1 FROM widget_bridge_messages i WHERE i.contact_id=c.id AND i.direction='inbound')) AS replied,
    (CASE WHEN c.id IS NULL THEN 0 ELSE (SELECT COALESCE(sum(k.clicks),0)::int FROM widget_bridge_messages km
      JOIN widget_bridge_links k ON k.batch_id=km.batch_id AND k.batch_position=km.batch_position WHERE km.contact_id=c.id) END) AS clicks,
    count(*) OVER()::int AS matching
    FROM widget_bridge_directory_sites d ${directoryJoin}
    WHERE d.app_id=$1 AND d.list_key=$4 AND ($5='' OR strpos(d.domain,$5)>0)
      AND CASE $6 WHEN 'all' THEN true WHEN 'new' THEN o.delivery IS NULL WHEN 'failed' THEN o.delivery='failed' ELSE o.delivery IS NOT NULL END
    ORDER BY d.domain LIMIT 100 OFFSET $7`, [...params(res), key.data, q, status, offset]);
  res.json({ sites: rows.map(({ matching: _matching, ...site }) => site), total: rows[0]?.matching ?? 0, hasMore: rows.length === 100 });
}));

// Fills the batch draft only: the Super Admin still reviews it and presses Start.
adminWidgetBridgeRouter.get('/directory/:key/next', handle(async (req, res) => {
  const key = directoryKey.refine(id => permitsDirectory(res, id)).safeParse(req.params.key);
  const limit = z.coerce.number().int().min(1).max(500).safeParse(req.query.limit);
  if (!key.success || !limit.success) { res.status(400).json({ error: 'invalid_directory' }); return; }
  const provider = directoryProvider(res, key.data);
  if (!provider) { res.status(409).json({ error: 'directory_provider_unsupported' }); return; }
  // Never-messaged sites only, in the list's order, skipping disabled or
  // deleting contacts (a batch would skip them) and widget providers' own sites.
  const { rows } = await bridgePool().query<{ url: string }>(`SELECT d.url FROM widget_bridge_directory_sites d ${directoryJoin}
    WHERE d.app_id=$1 AND d.list_key=$4 AND o.delivery IS NULL AND (c.id IS NULL OR (c.enabled AND NOT c.deleting))
    ORDER BY d.domain LIMIT $5`, [...params(res), key.data, limit.data + 50]);
  const message = await bridgePool().query<{ body: string }>('SELECT body FROM widget_bridge_directory_messages WHERE app_id=$1 AND list_key=$2', [params(res)[0], key.data]);
  res.json({ draft: { urls: rows.map(row => row.url).filter(url => !isBridgeProviderSite(url)).slice(0, limit.data), provider,
    ...(message.rows[0] ? { body: message.rows[0].body } : {}) } });
}));

// Sends a whole list in one campaign, back to back, with the list's default
// message: every site this inbox never messaged (`new`), or every site whose
// last send failed (`failed`, their contacts enabled again). Automatic: no
// approval between sites; only AUTO_BATCH_FAILURE_BRAKE (25) failures in a row pause it.
adminWidgetBridgeRouter.post('/directory/:key/send', handle(async (req, res) => {
  const key = directoryKey.refine(id => permitsDirectory(res, id)).safeParse(req.params.key);
  const body = z.object({ mode: z.enum(['new', 'failed']), clientBatchId: uuid }).strict().safeParse(req.body);
  if (!key.success || !body.success) { res.status(400).json({ error: 'invalid_directory' }); return; }
  const provider = directoryProvider(res, key.data);
  if (!provider) { res.status(409).json({ error: 'directory_provider_unsupported' }); return; }
  const [appId, ownerId, workspaceId] = params(res);
  // The same click retried (a lost answer) answers the campaign it started.
  const done = await bridgePool().query<{ count: number }>(`SELECT jsonb_array_length(sites) AS count FROM widget_bridge_batches
    WHERE app_id=$1 AND owner_id=$2 AND workspace_id=$3 AND id=$4`, [appId, ownerId, workspaceId, body.data.clientBatchId]);
  if (done.rows[0]) { res.status(202).json({ batch: { id: body.data.clientBatchId }, count: done.rows[0].count }); return; }
  const message = await bridgePool().query<{ body: string }>('SELECT body FROM widget_bridge_directory_messages WHERE app_id=$1 AND list_key=$2', [appId, key.data]);
  if (!message.rows[0]?.body) { res.status(409).json({ error: 'directory_message_required' }); return; }
  const { rows } = await bridgePool().query<{ url: string }>(`SELECT d.url FROM widget_bridge_directory_sites d ${directoryJoin}
    WHERE d.app_id=$1 AND d.list_key=$4 AND CASE WHEN $5='new' THEN o.delivery IS NULL AND (c.id IS NULL OR (c.enabled AND NOT c.deleting))
      ELSE o.delivery='failed' AND NOT c.deleting END
    ORDER BY d.domain LIMIT $6`, [appId, ownerId, workspaceId, key.data, body.data.mode, MAX_BATCH_SITES]);
  const urls = rows.map(row => row.url).filter(url => !isBridgeProviderSite(url));
  if (!urls.length) { res.status(409).json({ error: 'directory_nothing_to_send' }); return; }
  const result = await createBridgeBatch(bridgePool(), { appId, ownerId, workspaceId, id: body.data.clientBatchId, body: message.rows[0].body,
    urls, provider: toStoredProvider(provider), auto: true, reenable: body.data.mode === 'failed', linkBase: linkBase(req, res) });
  if ('reason' in result) { res.status(409).json({ error: result.reason }); return; }
  res.status(202).json({ batch: { id: result.id }, count: urls.length });
}));

// A list's default message (app-wide, like the lists). Empty clears it. Saving
// it never queues anything: it only fills the draft when the list is prepared.
adminWidgetBridgeRouter.put('/directory/:key/message', handle(async (req, res) => {
  const key = directoryKey.refine(id => permitsDirectory(res, id)).safeParse(req.params.key);
  const body = z.object({ body: z.string().trim().max(2000) }).strict().safeParse(req.body);
  if (!key.success || !body.success) { res.status(400).json({ error: 'invalid_directory' }); return; }
  const appId = params(res)[0];
  if (!body.data.body) {
    await bridgePool().query('DELETE FROM widget_bridge_directory_messages WHERE app_id=$1 AND list_key=$2', [appId, key.data]);
    res.json({ body: null }); return;
  }
  await bridgePool().query(`INSERT INTO widget_bridge_directory_messages(app_id,list_key,body) VALUES($1,$2,$3)
    ON CONFLICT(app_id,list_key) DO UPDATE SET body=EXCLUDED.body,updated_at=now()`, [appId, key.data, body.data.body]);
  res.json({ body: body.data.body });
}));

// A browser preview has no outbound path. Only a directory URL + provider
// may be requested; never accept identity, selectors or a message payload.
const previewInput = z.object({
  provider: z.enum(internationalBridgeProviders), url: z.string().max(2048), clientPreviewId: uuid,
}).strict();
const previewFields = 'id,status,url,provider,step,error';
adminWidgetBridgeRouter.post('/previews', handle(async (req, res) => {
  if (!isRespok(res)) { res.status(403).json({ error: 'provider_not_allowed' }); return; }
  const parsed = previewInput.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: 'invalid_preview' }); return; }
  const { provider, url, clientPreviewId } = parsed.data;
  if (!/^https:\/\/[a-z0-9.-]+\/$/.test(url) || !isSafeOutboundUrl(url) || new URL(url).href !== url) {
    res.status(400).json({ error: 'public_https_required' }); return;
  }
  if (isBridgeProviderSite(url)) { res.status(400).json({ error: 'provider_site_blocked' }); return; }
  const scope = params(res);
  const retry = async () => {
    const { rows } = await bridgePool().query<BridgePreview>(`SELECT ${previewFields} FROM widget_bridge_previews
      WHERE ${scoped} AND id=$4`, [...scope, clientPreviewId]);
    if (!rows.length) return false;
    const existing = rows[0];
    if (existing.provider !== provider || existing.url !== url) res.status(409).json({ error: 'preview_conflict' });
    else res.status(202).json({ preview: existing });
    return true;
  };
  if (await retry()) return;
  // Check directory membership before DNS and again atomically at admission.
  const domain = new URL(url).hostname;
  const exists = await bridgePool().query(`SELECT 1 FROM widget_bridge_directory_sites
    WHERE app_id=$1 AND list_key=$2 AND domain=$3 AND url=$4`, [scope[0],provider,domain,url]);
  if (!exists.rows.length) { res.status(400).json({ error: 'invalid_preview' }); return; }
  if (!(await checkOutboundUrl(url)).ok) { res.status(400).json({ error: 'public_https_required' }); return; }
  const { rows } = await bridgePool().query<BridgePreview>(`WITH slot AS (
    ${reserveRespokVisit}
      AND egress_route='auto' AND allowed_providers ? $5::text
      AND EXISTS(SELECT 1 FROM widget_bridge_directory_sites WHERE app_id=$1 AND list_key=$5 AND domain=$7 AND url=$6)
    RETURNING app_id,owner_id,workspace_id
  ), started AS (
    INSERT INTO widget_bridge_previews(app_id,owner_id,workspace_id,id,provider,url)
    SELECT app_id,owner_id,workspace_id,$4,$5,$6 FROM slot
    ON CONFLICT(app_id,owner_id,workspace_id) DO UPDATE SET id=EXCLUDED.id,provider=EXCLUDED.provider,url=EXCLUDED.url,
      status='queued',step='opening',created_at=now(),updated_at=now(),expires_at=EXCLUDED.expires_at,
      captured_at=NULL,frame=NULL,error=NULL,worker_id=NULL
    WHERE widget_bridge_previews.id<>EXCLUDED.id AND (widget_bridge_previews.status NOT IN ('queued','running')
      OR widget_bridge_previews.expires_at<=now())
    RETURNING *
  ), watching AS (
    INSERT INTO widget_bridge_live(app_id,owner_id,workspace_id,watch_until)
    SELECT app_id,owner_id,workspace_id,now()+interval '20 seconds' FROM started
    ON CONFLICT(app_id,owner_id,workspace_id) DO UPDATE SET watch_until=EXCLUDED.watch_until,
      contact_id=NULL,url=NULL,step=NULL,captured_at=NULL,frame=NULL
  ) SELECT ${previewFields} FROM started`, [...scope,clientPreviewId,provider,url,domain]);
  if (rows.length) { res.status(202).json({ preview: rows[0] }); return; }
  if (!(await retry())) res.status(409).json({ error: 'preview_conflict' });
}));

adminWidgetBridgeRouter.delete('/previews/:id', handle(async (req, res) => {
  if (!isRespok(res)) { res.status(403).json({ error: 'provider_not_allowed' }); return; }
  const id = uuid.safeParse(req.params.id);
  if (!id.success) { res.status(400).json({ error: 'invalid_preview' }); return; }
  const { rows } = await bridgePool().query(`UPDATE widget_bridge_previews SET
    status='stopped',step='stopped',updated_at=now(),expires_at=now()+interval '60 seconds',
    captured_at=NULL,frame=NULL,error=NULL,worker_id=NULL
    WHERE ${scoped} AND id=$4 AND status IN ('queued','running') AND expires_at>now() RETURNING id`,
    [...params(res),id.data]);
  res.json({ stopped: !!rows.length });
}));

// Live view: each read renews "someone is watching" for 20 s, which is the only
// time the worker captures; it answers the inbox's one latest frame. A frame
// older than 10 s is no longer live (the session ended or the worker stopped).
adminWidgetBridgeRouter.get('/live', handle(async (_req, res) => {
  const { rows } = await bridgePool().query<{ contact_id: string | null; url: string | null; step: BridgeLiveStep | null;
    captured_at: string | null; frame: Buffer | null; fresh: boolean }>(`INSERT INTO widget_bridge_live(app_id,owner_id,workspace_id,watch_until)
    SELECT app_id,owner_id,workspace_id,now()+interval '20 seconds' FROM widget_bridge_settings WHERE ${scoped} AND NOT deleting
    ON CONFLICT(app_id,owner_id,workspace_id) DO UPDATE SET watch_until=EXCLUDED.watch_until
    RETURNING contact_id,url,step,captured_at,frame,COALESCE(captured_at>now()-interval '10 seconds',false) AS fresh`, params(res));
  const row = rows[0];
  const frame: BridgeLiveFrame = {
    live: !!row?.fresh && !!row.contact_id, contactId: row?.contact_id ?? null, url: row?.url ?? null,
    step: row?.step ?? null, capturedAt: row?.captured_at ?? null,
    image: row?.frame ? `data:image/jpeg;base64,${Buffer.from(row.frame).toString('base64')}` : null,
  };
  // The active campaign and why it is, or is not, moving on. Its last result is
  // the site before the next one: a later site that was turned off meanwhile
  // has its result early.
  const campaign = await bridgePool().query<BridgeLiveCampaign>(`SELECT b.id,b.status,b.review_version,b.next_send_at,
    jsonb_array_length(b.sites) AS total,
    (SELECT count(*)::int FROM widget_bridge_messages m WHERE m.batch_id=b.id AND m.delivery NOT IN ('queued','preparing','dispatching')) AS done,
    (SELECT count(*)::int FROM widget_bridge_messages m WHERE m.batch_id=b.id AND m.delivery='sent') AS sent,
    (SELECT count(*)::int FROM widget_bridge_messages m WHERE m.batch_id=b.id AND m.delivery='failed') AS failed,
    n.batch_position AS next_position,n.url AS next_url,l.url AS last_url,l.error AS last_error,
    CASE WHEN b.status='running' THEN CASE WHEN b.next_send_at>now() THEN 'wait' ELSE 'next' END
      WHEN l.delivery='uncertain' THEN 'uncertain'
      WHEN (SELECT count(*) FILTER (WHERE t.delivery='failed') FROM (SELECT m.delivery FROM widget_bridge_messages m
        WHERE m.batch_id=b.id AND m.delivery IN ('sent','uncertain','failed') AND m.batch_position>b.brake_from
          AND (n.batch_position IS NULL OR m.batch_position<n.batch_position) ORDER BY m.batch_position DESC LIMIT 5) t)>=5 THEN 'failures'
      WHEN n.batch_position>b.approved_through THEN 'round'
      ELSE 'stopped' END AS state
    FROM widget_bridge_batches b
    LEFT JOIN LATERAL (SELECT m.batch_position,c.url FROM widget_bridge_messages m JOIN widget_bridge_contacts c ON c.id=m.contact_id
      WHERE m.batch_id=b.id AND m.delivery IN ('queued','preparing','dispatching') ORDER BY m.batch_position LIMIT 1) n ON true
    LEFT JOIN LATERAL (SELECT m.delivery,m.error,c.url FROM widget_bridge_messages m JOIN widget_bridge_contacts c ON c.id=m.contact_id
      WHERE m.batch_id=b.id AND m.delivery IN ('sent','uncertain','failed') AND (n.batch_position IS NULL OR m.batch_position<n.batch_position)
      ORDER BY m.batch_position DESC LIMIT 1) l ON true
    WHERE b.app_id=$1 AND b.owner_id=$2 AND b.workspace_id=$3 AND b.status IN ('running','paused')
    ORDER BY b.created_at DESC LIMIT 1`, params(res));
  res.setHeader('Cache-Control', 'no-store');
  if (isRespok(res) && !campaign.rows.length) {
    const result = await bridgePool().query<BridgePreview & { frame: Buffer | null; captured_at: string | null }>(
      `SELECT ${previewFields},frame,captured_at FROM widget_bridge_previews
        WHERE ${scoped} AND expires_at>now()`, params(res));
    if (result.rows.length) {
      const { frame: jpeg, captured_at: capturedAt, ...preview } = result.rows[0];
      const snapshot: BridgeLiveFrame = {
        live: preview.status === 'queued' || preview.status === 'running', contactId: null,
        url: preview.url, step: preview.step, capturedAt,
        image: jpeg && preview.status !== 'stopped' ? `data:image/jpeg;base64,${Buffer.from(jpeg).toString('base64')}` : null,
      };
      res.json({ frame: snapshot, campaign: null, preview });
      return;
    }
  }
  res.json({ frame, campaign: campaign.rows[0] ?? null, ...(isRespok(res) ? { preview: null } : {}) });
}));

adminWidgetBridgeRouter.get('/contacts', handle(async (req, res) => {
  const before = req.query.before === undefined ? null : uuid.safeParse(req.query.before);
  if (before && !before.success) { res.status(400).json({ error: 'invalid_cursor' }); return; }
  const filter = req.query.aiReplied;
  if (filter !== undefined && filter !== 'true') { res.status(400).json({ error: 'invalid_cursor' }); return; }
  // Finish expired deletions even when the dedicated worker is stopped.
  await bridgePool().query(`DELETE FROM widget_bridge_contacts WHERE ${scoped} AND deleting
    AND (lease_until IS NULL OR lease_until<now())`, params(res));
  await bridgePool().query(`DELETE FROM widget_bridge_settings s WHERE ${scoped} AND deleting
    AND NOT EXISTS(SELECT 1 FROM widget_bridge_contacts c WHERE c.app_id=s.app_id AND c.owner_id=s.owner_id AND c.workspace_id=s.workspace_id)`, params(res));
  const { rows } = await bridgePool().query(`SELECT ${columns} FROM widget_bridge_contacts
    WHERE ${scoped} ${filter === 'true' ? 'AND ai_replied_at IS NOT NULL AND NOT deleting' : ''} AND ($4::uuid IS NULL OR (created_at,id)<
      (SELECT created_at,id FROM widget_bridge_contacts WHERE ${scoped} AND id=$4))
    ORDER BY created_at DESC,id DESC LIMIT 100`, [...params(res),before && before.success ? before.data : null]);
  res.json({ contacts: rows.map(apiBridgeContact), hasMore: rows.length===100 });
}));

/**
 * The inbox: only sites this inbox has actually messaged (sent, or sent with
 * an unknown result) or that wrote to it, newest activity first. A site still
 * queued or never reached is not listed: it has no conversation yet.
 */
adminWidgetBridgeRouter.get('/inbox', handle(async (req, res) => {
  const filter = bridgeInboxFilters.find(value => value === (req.query.filter ?? 'all'));
  const q = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
  const offset = Number(req.query.offset ?? 0);
  if (!filter || q.length > 100 || !Number.isInteger(offset) || offset < 0 || offset > 100000) { res.status(400).json({ error: 'invalid_cursor' }); return; }
  // Archive only this campaign's entries. Keep unrelated conversations at
  // the same site, and keep outcomes in campaign history and discovery.
  const archived = isRespok(res) ? `archived AS (
    SELECT id FROM widget_bridge_batches WHERE app_id=$1 AND owner_id=$2 AND workspace_id=$3 AND discard_session
  ),` : '';
  const inInbox = archived ? 'AND NOT EXISTS (SELECT 1 FROM archived a WHERE a.id=m.batch_id)' : '';
  const sites = `WITH ${archived} s AS (
    SELECT c.id,c.name,c.url,c.enabled,c.deleting,c.last_error,c.ai_replied_at,c.ai_reply_label,
      o.first_sent_at,o.last_sent_at,o.sent::int,o.uncertain::int,i.replies::int,i.last_reply_at,
      l.direction AS last_direction,l.body AS last_body,l.delivery AS last_delivery,l.created_at AS last_at,
      k.clicks::int,k.first_click_at
    FROM widget_bridge_contacts c
    CROSS JOIN LATERAL (SELECT min(COALESCE(m.delivered_at,m.created_at)) AS first_sent_at,max(COALESCE(m.delivered_at,m.created_at)) AS last_sent_at,
        count(*) FILTER (WHERE m.delivery='sent') AS sent,count(*) FILTER (WHERE m.delivery='uncertain') AS uncertain
      FROM widget_bridge_messages m WHERE m.contact_id=c.id AND m.direction='outbound' AND m.delivery IN ('sent','uncertain') ${inInbox}) o
    CROSS JOIN LATERAL (SELECT count(*) AS replies,max(m.created_at) AS last_reply_at
      FROM widget_bridge_messages m WHERE m.contact_id=c.id AND m.direction='inbound') i
    CROSS JOIN LATERAL (SELECT m.direction,left(m.body,160) AS body,m.delivery,COALESCE(m.delivered_at,m.created_at) AS created_at
      FROM widget_bridge_messages m WHERE m.contact_id=c.id AND (m.direction='inbound' OR m.delivery IN ('sent','uncertain')) ${inInbox}
      ORDER BY COALESCE(m.delivered_at,m.created_at) DESC,m.id DESC LIMIT 1) l
    CROSS JOIN LATERAL (SELECT COALESCE(sum(k.clicks),0) AS clicks,min(k.first_click_at) AS first_click_at
      FROM widget_bridge_messages m JOIN widget_bridge_links k ON k.batch_id=m.batch_id AND k.batch_position=m.batch_position
      WHERE m.contact_id=c.id AND m.batch_id IS NOT NULL ${inInbox}) k
    WHERE c.app_id=$1 AND c.owner_id=$2 AND c.workspace_id=$3 AND NOT c.deleting
  )`;
  const [list, counts] = await Promise.all([
    bridgePool().query<BridgeInboxSite>(`${sites} SELECT * FROM s
      WHERE ($4='all' OR ($4='replied' AND replies>0) OR ($4='unanswered' AND replies=0) OR ($4='ai' AND ai_replied_at IS NOT NULL) OR ($4='clicked' AND clicks>0))
        AND ($5='' OR position($5 in lower(url))>0 OR position($5 in lower(name))>0)
      ORDER BY last_at DESC,id DESC LIMIT 51 OFFSET $6`, [...params(res), filter, q, offset]),
    bridgePool().query<BridgeInboxCounts>(`${sites} SELECT count(*)::int AS "all",count(*) FILTER (WHERE replies>0)::int AS replied,
      count(*) FILTER (WHERE replies=0)::int AS unanswered,count(*) FILTER (WHERE ai_replied_at IS NOT NULL)::int AS ai,count(*) FILTER (WHERE clicks>0)::int AS clicked FROM s`, params(res)),
  ]);
  res.set('Cache-Control', 'no-store');
  res.json({ sites: list.rows.slice(0, 50), counts: counts.rows[0], hasMore: list.rows.length > 50 });
}));

adminWidgetBridgeRouter.post('/contacts', handle(async (req, res) => {
  const parsed = bridgeContactSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: parsed.error.issues.some(issue => issue.message === 'provider_site_blocked') ? 'provider_site_blocked' : 'invalid_contact' }); return; }
  const value = parsed.data;
  if ((value.provider !== 'auto' && !permitsProvider(res, value.provider)) ||
      (isRespok(res) && Object.keys(value.selectors).length > 0)) {
    res.status(400).json({ error: 'invalid_contact' }); return;
  }
  if (!(await checkOutboundUrl(value.url)).ok) { res.status(400).json({ error: 'public_https_required' }); return; }
  const url = new URL(value.url); url.hash = '';
  const name = value.name || url.hostname;
  const { rows } = await bridgePool().query(`INSERT INTO widget_bridge_contacts
    (app_id,owner_id,workspace_id,name,url,provider,selectors,enabled)
    SELECT $1,$2,$3,$4,$5,$6,$7::jsonb,$8 FROM widget_bridge_settings
    WHERE ${scoped} AND NOT deleting
    ON CONFLICT(app_id,owner_id,workspace_id,url) DO NOTHING RETURNING ${columns}`,
    [...params(res), name, url.toString(), value.provider, JSON.stringify(value.selectors), value.enabled]);
  if (!rows.length) { res.status(409).json({ error: 'save_settings_or_duplicate_site' }); return; }
  res.status(201).json({ contact: apiBridgeContact(rows[0]) });
}));

adminWidgetBridgeRouter.patch('/contacts/:id', handle(async (req, res) => {
  const id = uuid.safeParse(req.params.id);
  const body = z.object({ enabled: z.boolean() }).strict().safeParse(req.body);
  if (!id.success || !body.success) { res.status(400).json({ error: 'invalid_contact' }); return; }
  const target = await bridgePool().query<{ url: string }>(`SELECT url FROM widget_bridge_contacts WHERE ${scoped} AND id=$4`, [...params(res),id.data]);
  if (body.data.enabled && target.rows[0] && isBridgeProviderSite(target.rows[0].url)) { res.status(400).json({ error: 'provider_site_blocked' }); return; }
  const { rows } = await bridgePool().query(`WITH changed AS (
    UPDATE widget_bridge_contacts SET enabled=$5,generation=generation+1,next_poll_at=now(),status='idle',last_error=NULL
    WHERE ${scoped} AND id=$4 AND NOT deleting RETURNING ${columns}
  ), cancelled AS (
    UPDATE widget_bridge_messages SET delivery=CASE WHEN delivery='dispatching' THEN 'uncertain' ELSE 'cancelled' END,
    error='connection_changed' WHERE contact_id IN (SELECT id FROM changed)
    AND delivery IN ('queued','preparing','dispatching') RETURNING id
  ) SELECT * FROM changed`, [...params(res), id.data, body.data.enabled]);
  if (!rows.length) { res.status(404).json({ error: 'contact_not_found' }); return; }
  res.json({ contact: apiBridgeContact(rows[0]) });
}));

adminWidgetBridgeRouter.put('/contacts/:id/ai-reply', handle(async (req, res) => {
  const id = uuid.safeParse(req.params.id);
  const body = z.object({ aiReplied: z.boolean() }).strict().safeParse(req.body);
  if (!id.success || !body.success) { res.status(400).json({ error: 'invalid_contact' }); return; }
  const { rows } = await bridgePool().query(`UPDATE widget_bridge_contacts SET
    ai_replied_at=CASE WHEN $5 THEN now() ELSE NULL END,
    ai_reply_source=CASE WHEN $5 THEN 'manual' ELSE NULL END,ai_reply_label=NULL
    WHERE ${scoped} AND id=$4 AND NOT deleting RETURNING ${columns}`, [...params(res),id.data,body.data.aiReplied]);
  if (!rows.length) { res.status(404).json({ error: 'contact_not_found' }); return; }
  res.json({ contact: apiBridgeContact(rows[0]) });
}));

adminWidgetBridgeRouter.delete('/contacts/:id', handle(async (req, res) => {
  const id = uuid.safeParse(req.params.id);
  if (!id.success) { res.status(400).json({ error: 'invalid_contact' }); return; }
  // Defer hard deletion until the browser lease ends. A separate reaper can
  // finish this after a worker crash; no application data is touched.
  const { rows } = await bridgePool().query(`UPDATE widget_bridge_contacts SET enabled=false,deleting=true,
    generation=generation+1,status='deleting',session_envelope=NULL
    WHERE ${scoped} AND id=$4 RETURNING id`, [...params(res), id.data]);
  if (!rows.length) { res.status(404).json({ error: 'contact_not_found' }); return; }
  await bridgePool().query(`DELETE FROM widget_bridge_contacts WHERE ${scoped} AND id=$4
    AND deleting AND (lease_until IS NULL OR lease_until<now())`, [...params(res), id.data]);
  res.status(202).json({ deleting: true });
}));

// Replies are read on demand: opening a conversation asks the worker to visit
// that site once and read its widget's message list. A request within 30 s of
// the last finished check, or while one is pending, adds nothing. A site that
// was turned off is not visited: its check waits until it is on again.
const checkColumns = `check_requested_at,checked_at,
  (enabled AND check_requested_at IS NOT NULL AND (checked_at IS NULL OR checked_at<check_requested_at)) AS checking`;
adminWidgetBridgeRouter.post('/contacts/:id/check', handle(async (req, res) => {
  const id = uuid.safeParse(req.params.id);
  if (!id.success) { res.status(400).json({ error: 'invalid_contact' }); return; }
  const updated = await bridgePool().query(`UPDATE widget_bridge_contacts SET check_requested_at=now()
    WHERE ${scoped} AND id=$4 AND enabled AND NOT deleting
      AND NOT (check_requested_at IS NOT NULL AND (checked_at IS NULL OR checked_at<check_requested_at))
      AND (checked_at IS NULL OR checked_at<now()-interval '30 seconds')
    RETURNING ${checkColumns}`, [...params(res), id.data]);
  if (updated.rows.length) { res.json({ check: updated.rows[0] }); return; }
  const { rows } = await bridgePool().query(`SELECT ${checkColumns} FROM widget_bridge_contacts WHERE ${scoped} AND id=$4`, [...params(res), id.data]);
  if (!rows.length) { res.status(404).json({ error: 'contact_not_found' }); return; }
  res.json({ check: rows[0] });
}));
adminWidgetBridgeRouter.get('/contacts/:id/check', handle(async (req, res) => {
  const id = uuid.safeParse(req.params.id);
  if (!id.success) { res.status(400).json({ error: 'invalid_contact' }); return; }
  const { rows } = await bridgePool().query(`SELECT ${checkColumns} FROM widget_bridge_contacts WHERE ${scoped} AND id=$4`, [...params(res), id.data]);
  if (!rows.length) { res.status(404).json({ error: 'contact_not_found' }); return; }
  res.json({ check: rows[0] });
}));

adminWidgetBridgeRouter.get('/contacts/:id/messages', handle(async (req, res) => {
  const id = uuid.safeParse(req.params.id);
  const before = req.query.before === undefined ? null : uuid.safeParse(req.query.before);
  if (!id.success || (before && !before.success)) { res.status(400).json({ error: 'invalid_cursor' }); return; }
  const { rows } = await bridgePool().query(`SELECT m.id,m.contact_id,m.direction,m.body,m.delivery,m.dedupe_key,m.error,m.ai_label,m.created_at,m.delivered_at
    FROM widget_bridge_messages m JOIN widget_bridge_contacts c ON c.id=m.contact_id
    WHERE c.app_id=$1 AND c.owner_id=$2 AND c.workspace_id=$3 AND c.id=$4
      AND ($5::uuid IS NULL OR (m.created_at,m.id)<
        (SELECT created_at,id FROM widget_bridge_messages WHERE id=$5 AND contact_id=$4))
    ORDER BY m.created_at DESC,m.id DESC LIMIT 100`, [...params(res), id.data, before && before.success ? before.data : null]);
  res.json({ messages: rows.reverse(), hasMore: rows.length === 100 });
}));

adminWidgetBridgeRouter.post('/contacts/:id/messages', handle(async (req, res) => {
  const id = uuid.safeParse(req.params.id);
  const parsed = bridgeMessageSchema.safeParse(req.body);
  if (!id.success || !parsed.success) { res.status(400).json({ error: 'invalid_message' }); return; }
  const { body, clientMessageId } = parsed.data;
  const target = await bridgePool().query<{ url: string }>(`SELECT url FROM widget_bridge_contacts WHERE ${scoped} AND id=$4`, [...params(res),id.data]);
  if (target.rows[0] && isBridgeProviderSite(target.rows[0].url)) { res.status(400).json({ error: 'provider_site_blocked' }); return; }
  const { rows } = await bridgePool().query(`INSERT INTO widget_bridge_messages(contact_id,direction,body,delivery,dedupe_key)
    SELECT c.id,'outbound',$5,'queued',$6 FROM widget_bridge_contacts c
    JOIN widget_bridge_settings s USING(app_id,owner_id,workspace_id)
    WHERE c.app_id=$1 AND c.owner_id=$2 AND c.workspace_id=$3 AND c.id=$4
      AND c.enabled AND s.enabled AND NOT c.deleting
      AND (SELECT count(*) FROM widget_bridge_messages WHERE contact_id=c.id AND delivery='queued')<50
    ON CONFLICT(contact_id,direction,dedupe_key) DO UPDATE SET dedupe_key=EXCLUDED.dedupe_key
      WHERE widget_bridge_messages.body=EXCLUDED.body RETURNING id,delivery`,
    [...params(res), id.data, body, clientMessageId]);
  if (!rows.length) { res.status(409).json({ error: 'bridge_disabled_or_queue_full' }); return; }
  // A new message is a new try: a failed earlier visit does not hold it back.
  await bridgePool().query('UPDATE widget_bridge_contacts SET next_poll_at=now(),last_error=NULL WHERE id=$1', [id.data]);
  res.status(202).json({ message: rows[0] });
}));

adminWidgetBridgeRouter.get('/batches', handle(async (_req, res) => {
  const { rows } = await bridgePool().query(`SELECT b.id,b.body,b.status,b.created_at,b.round_size,b.interval_seconds,b.approved_through,b.review_version,b.next_send_at,jsonb_array_length(b.sites) AS total,
    count(m.id) FILTER (WHERE m.delivery IN ('queued','preparing','dispatching'))::int AS pending,
    count(m.id) FILTER (WHERE m.delivery='sent')::int AS sent,
    count(m.id) FILTER (WHERE m.delivery='failed')::int AS failed,
    count(m.id) FILTER (WHERE m.delivery='uncertain')::int AS uncertain,
    (jsonb_array_length(b.sites)-count(m.id) FILTER (WHERE m.delivery<>'cancelled'))::int AS skipped,
    (SELECT count(DISTINCT k.batch_position)::int FROM widget_bridge_links k WHERE k.batch_id=b.id AND k.clicks>0) AS clicked
    FROM widget_bridge_batches b LEFT JOIN widget_bridge_messages m ON m.batch_id=b.id
    WHERE b.app_id=$1 AND b.owner_id=$2 AND b.workspace_id=$3
    GROUP BY b.id ORDER BY b.created_at DESC LIMIT 20`, params(res));
  res.json({ batches: rows });
}));

adminWidgetBridgeRouter.get('/batches/:id', handle(async (req, res) => {
  const id = uuid.safeParse(req.params.id);
  // A campaign may hold a whole list: items come 200 at a time.
  const offset = z.coerce.number().int().min(0).max(MAX_BATCH_SITES).default(0).safeParse(req.query.offset);
  if (!id.success || !offset.success) { res.status(400).json({ error: 'invalid_batch' }); return; }
  const { rows } = await bridgePool().query<BridgeBatchItem>(`SELECT site.url,site.position::int,m.contact_id,
    COALESCE(m.delivery,'skipped') AS delivery,m.error,
    (SELECT COALESCE(sum(k.clicks),0)::int FROM widget_bridge_links k WHERE k.batch_id=b.id AND k.batch_position=site.position) AS clicks
    FROM widget_bridge_batches b CROSS JOIN LATERAL jsonb_array_elements_text(b.sites) WITH ORDINALITY site(url,position)
    LEFT JOIN widget_bridge_messages m ON m.batch_id=b.id AND m.batch_position=site.position
    WHERE b.app_id=$1 AND b.owner_id=$2 AND b.workspace_id=$3 AND b.id=$4 AND site.position>$5 ORDER BY site.position LIMIT 201`,
    [...params(res),id.data,offset.data]);
  res.json({ items: rows.slice(0, 200).map(row => isBridgeProviderSite(row.url) && row.delivery === 'skipped' ? { ...row, error: 'provider_site_blocked' } : row),
    hasMore: rows.length > 200 });
}));

adminWidgetBridgeRouter.post('/batches', handle(async (req, res) => {
  const parsed = bridgeBatchSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: 'invalid_batch' }); return; }
  const { body, clientBatchId, provider } = parsed.data;
  if (provider && !permitsProvider(res, provider)) { res.status(400).json({ error: 'invalid_batch' }); return; }
  const urls = [...new Set(parsed.data.urls.map(value => { const u = new URL(value); u.hash=''; return u.toString(); }))];
  const [appId, ownerId, workspaceId] = params(res);
  // Links are tracked under the panel's own origin: the browser's Origin,
  // already checked against the dashboard's origins for this cookie mutation,
  // and checked again here. Without one (a script, a test), and for RESPOK, they stay as written.
  const result = await createBridgeBatch(bridgePool(), { appId, ownerId, workspaceId, id: clientBatchId, body, urls,
    provider: provider || null, auto: parsed.data.auto === true, linkBase: linkBase(req, res) });
  if ('reason' in result) { res.status(409).json({ error: result.reason }); return; }
  res.status(202).json({ batch: { id: result.id } });
}));

adminWidgetBridgeRouter.delete('/batches/:id', handle(async (req, res) => {
  const id = uuid.safeParse(req.params.id);
  if (!id.success) { res.status(400).json({ error: 'invalid_batch' }); return; }
  const { rows } = await bridgePool().query(`WITH stopped AS (
    UPDATE widget_bridge_batches SET status='cancelled' WHERE ${scoped} AND id=$4 AND status IN ('running','paused') RETURNING id
  ), fenced AS (
    UPDATE widget_bridge_contacts SET generation=generation+1,next_poll_at=now()
    WHERE id IN (SELECT contact_id FROM widget_bridge_messages WHERE batch_id IN (SELECT id FROM stopped)
      AND delivery IN ('queued','preparing','dispatching')) RETURNING id
  ), cancelled AS (
    UPDATE widget_bridge_messages SET delivery=CASE WHEN delivery='dispatching' THEN 'uncertain' ELSE 'cancelled' END,
      error='batch_cancelled' WHERE batch_id IN (SELECT id FROM stopped)
      AND delivery IN ('queued','preparing','dispatching') RETURNING id
  ) SELECT id FROM stopped`, [...params(res),id.data]);
  res.json({ stopped: rows.length>0 });
}));


adminWidgetBridgeRouter.post('/batches/:id/continue', handle(async (req, res) => {
  const id = uuid.safeParse(req.params.id);
  const body = z.object({ reviewVersion: z.number().int().nonnegative(), auto: z.boolean().optional() }).strict().safeParse(req.body);
  if (!id.success || !body.success) { res.status(400).json({ error: 'invalid_batch' }); return; }
  // Versioned approvals cannot accidentally approve another round on retry.
  // auto: the rest of the list becomes one round, with no approval between sites.
  // brake_from: every result so far was reviewed, so failures in a row are
  // counted anew from the next site.
  const { rows } = await bridgePool().query(`UPDATE widget_bridge_batches b SET status='running',
    brake_from=COALESCE((SELECT min(m.batch_position) FROM widget_bridge_messages m WHERE m.batch_id=b.id
      AND m.delivery IN ('queued','preparing','dispatching')),jsonb_array_length(b.sites)+1)-1,
    round_size=CASE WHEN $6 THEN jsonb_array_length(b.sites) ELSE b.round_size END,
    auto=b.auto OR $6,
    approved_through=CASE WHEN $6 THEN jsonb_array_length(b.sites) WHEN EXISTS(SELECT 1 FROM widget_bridge_messages m WHERE m.batch_id=b.id
      AND m.batch_position<=b.approved_through AND m.delivery='queued') THEN b.approved_through
      ELSE LEAST(jsonb_array_length(b.sites),b.approved_through+b.round_size) END
    WHERE b.app_id=$1 AND b.owner_id=$2 AND b.workspace_id=$3 AND b.id=$4
      AND b.status='paused' AND b.review_version=$5
      AND EXISTS(SELECT 1 FROM widget_bridge_settings s WHERE s.app_id=b.app_id AND s.owner_id=b.owner_id
        AND s.workspace_id=b.workspace_id AND s.enabled AND NOT s.deleting)
    RETURNING id`, [...params(res),id.data,body.data.reviewVersion,body.data.auto === true]);
  if (!rows.length) { res.status(409).json({ error: 'batch_conflict' }); return; }
  res.json({ batch: rows[0] });
}));
