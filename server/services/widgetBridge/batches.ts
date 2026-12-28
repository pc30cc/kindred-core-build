import { createHash, randomBytes } from 'node:crypto';
import type { Queryable } from '../../db/postgrest/types.js';
import { isBridgeProviderSite } from '../../../shared/widgetBridgeTargets.js';
import { bridgeLinkToken, trackBridgeLinks } from '../../../shared/widgetBridgeLinks.js';

/** The most sites one campaign may hold: a whole imported list in one go. */
export const MAX_BATCH_SITES = 20000;

export interface BridgeBatchInput {
  appId: string; ownerId: string; workspaceId: string;
  /** The client's id for this request; a retry with the same input is a no-op. */
  id: string;
  body: string;
  /** Normalized https URLs, in sending order, without duplicates. */
  urls: string[];
  /** The stored provider every site must be sent through, or null for automatic detection. */
  provider: string | null;
  /** The whole list is one round: no approval between sites. */
  auto: boolean;
  /** Send again to sites that failed before: their contacts are enabled again. */
  reenable?: boolean;
  /** The panel's https origin for tracking links, or null to send links as written. */
  linkBase: string | null;
}

export type BridgeBatchResult = { created: true; id: string } | { created: false; reason: 'batch_conflict' };

// A preview and a real campaign share the live view but never share work.
// Compare against the revision seen at the start of this statement. If
// concurrent starts both saw an empty inbox, only one can advance it.
export const reserveRespokVisit = `UPDATE widget_bridge_settings SET visit_revision=visit_revision+1
  WHERE app_id=$1 AND owner_id=$2 AND workspace_id=$3 AND enabled AND NOT deleting
    AND visit_revision=(SELECT prior.visit_revision FROM widget_bridge_settings prior
      WHERE prior.app_id=$1 AND prior.owner_id=$2 AND prior.workspace_id=$3)
    AND NOT EXISTS(SELECT 1 FROM widget_bridge_previews WHERE app_id=$1 AND owner_id=$2 AND workspace_id=$3
      AND status IN ('queued','running') AND expires_at>now())
    AND NOT EXISTS(SELECT 1 FROM widget_bridge_batches WHERE app_id=$1 AND owner_id=$2 AND workspace_id=$3
      AND status IN ('running','paused'))`;

/**
 * Creates a campaign in one atomic statement: an active-scope unique index
 * keeps one running campaign per inbox, and a retry cannot duplicate a
 * destination. Each site gets its own tracking links (shared/widgetBridgeLinks.ts).
 */
export async function createBridgeBatch(pool: Queryable, input: BridgeBatchInput): Promise<BridgeBatchResult> {
  const { appId, ownerId, workspaceId, id, body, urls, provider, auto } = input;
  const reenable = input.reenable === true;
  const hash = createHash('sha256').update(JSON.stringify({ body, urls, ...(provider ? { provider } : {}),
    ...(auto ? { auto } : {}), ...(reenable ? { reenable } : {}) })).digest('hex');
  const scope = [appId, ownerId, workspaceId];
  const existing = await pool.query<{ id: string; request_hash: string }>(
    'SELECT id,request_hash FROM widget_bridge_batches WHERE app_id=$1 AND owner_id=$2 AND workspace_id=$3 AND id=$4', [...scope, id]);
  if (existing.rows.length) {
    return existing.rows[0].request_hash === hash ? { created: true, id } : { created: false, reason: 'batch_conflict' };
  }
  const base = input.linkBase;
  const tracked = urls.map(() => base ? trackBridgeLinks(body, base, () => bridgeLinkToken(randomBytes)) : { body, links: [] });
  const bodies = tracked.map(item => item.body);
  const links = tracked.flatMap((item, index) => item.links.map(link => ({ p: index + 1, ...link })));
  const respok = appId === 'respok';
  const { rows } = await pool.query<{ id: string }>(`WITH
    ${respok ? `slot AS (${reserveRespokVisit} RETURNING *),` : ''} batch AS (
    INSERT INTO widget_bridge_batches(id,app_id,owner_id,workspace_id,body,sites,request_hash,round_size,interval_seconds,approved_through,auto)
    SELECT $4,$1,$2,$3,$5,$6::jsonb,$7,
      CASE WHEN $12 THEN jsonb_array_length($6::jsonb) ELSE round_size END,interval_seconds,
      CASE WHEN $12 THEN jsonb_array_length($6::jsonb) ELSE round_size END,$12::boolean FROM ${respok ? 'slot' : 'widget_bridge_settings'}
    WHERE app_id=$1 AND owner_id=$2 AND workspace_id=$3 AND enabled AND NOT deleting AND jsonb_array_length(allowed_providers)>0
      AND ($9::text IS NULL OR allowed_providers ? $9::text)
    ON CONFLICT DO NOTHING RETURNING *
  ), ${respok ? `clear_preview AS (
    DELETE FROM widget_bridge_previews WHERE app_id=$1 AND owner_id=$2 AND workspace_id=$3 AND EXISTS(SELECT 1 FROM batch)
  ),` : ''} sites AS (
    SELECT site.url,site.position FROM batch CROSS JOIN LATERAL jsonb_array_elements_text(batch.sites) WITH ORDINALITY site(url,position)
  ), contacts AS (
    INSERT INTO widget_bridge_contacts(app_id,owner_id,workspace_id,name,url,provider,enabled)
    SELECT $1,$2,$3,substring(url from '^https://([^/:]+)'),url,COALESCE($9::text,'auto'),true FROM sites
    WHERE NOT (url = ANY($8::text[]))
    ON CONFLICT(app_id,owner_id,workspace_id,url) DO UPDATE SET url=EXCLUDED.url,next_poll_at=now(),
      -- A manual, one-site correction after a failed discovery match. Never
      -- redirect an established session, a live visit or an uncertain delivery.
      provider=CASE WHEN $1='respok' AND NOT $12::boolean AND jsonb_array_length($6::jsonb)=1
          AND $9::text IN ('crisp','livechat','tidio','jivochat')
          AND widget_bridge_contacts.provider NOT IN ('auto',$9::text)
          AND widget_bridge_contacts.session_envelope IS NULL AND widget_bridge_contacts.lease_owner IS NULL
          AND widget_bridge_contacts.last_error IS NOT NULL
          AND EXISTS (SELECT 1 FROM widget_bridge_messages old
            WHERE old.contact_id=widget_bridge_contacts.id AND old.delivery='failed'
            AND old.batch_id IS NOT NULL AND old.required_provider=widget_bridge_contacts.provider)
          AND NOT EXISTS (SELECT 1 FROM widget_bridge_messages old
            WHERE old.contact_id=widget_bridge_contacts.id AND old.delivery NOT IN ('failed','cancelled'))
        THEN $9::text ELSE widget_bridge_contacts.provider END,
      enabled=widget_bridge_contacts.enabled OR $13,
      status=CASE WHEN $13 AND NOT widget_bridge_contacts.enabled THEN 'idle' ELSE widget_bridge_contacts.status END,
      last_error=CASE WHEN $13 THEN NULL ELSE widget_bridge_contacts.last_error END
      WHERE (widget_bridge_contacts.enabled OR $13) AND NOT widget_bridge_contacts.deleting
    RETURNING id,url
  ), messages AS (
    INSERT INTO widget_bridge_messages(contact_id,direction,body,delivery,dedupe_key,batch_id,batch_position,created_at,required_provider)
    SELECT c.id,'outbound',COALESCE($10::jsonb->>((s.position-1)::int),$5),'queued',$4::text||':'||s.position,b.id,s.position,
      statement_timestamp()+s.position*interval '1 microsecond',$9::text
    FROM contacts c JOIN sites s USING(url) CROSS JOIN batch b RETURNING batch_position
  ), links AS (
    INSERT INTO widget_bridge_links(token,app_id,owner_id,workspace_id,batch_id,batch_position,target)
    SELECT l->>'token',$1,$2,$3,b.id,(l->>'p')::int,l->>'target'
    FROM batch b CROSS JOIN jsonb_array_elements($11::jsonb) l
    WHERE (l->>'p')::int IN (SELECT batch_position FROM messages)
  ) SELECT id FROM batch`, [...scope, id, body, JSON.stringify(urls), hash, urls.filter(isBridgeProviderSite), provider,
    JSON.stringify(bodies), JSON.stringify(links), auto, reenable]);
  return rows.length ? { created: true, id: rows[0].id } : { created: false, reason: 'batch_conflict' };
}
