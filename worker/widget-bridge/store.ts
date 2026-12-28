import { explicitAiResponder } from './aiReply.js';
import type { Queryable } from '../../server/db/postgrest/types.js';
import type { BridgeContact, BridgeIdentity, BridgeMessage } from '../../shared/widgetBridge.js';
import type { StoredBridgeAllowedProvider, StoredBridgeProvider } from '../../server/services/widgetBridge/providerIds.js';
import type { SecretEnvelope } from '../../server/lib/pluginCrypto.js';
import type { RemoteMessage } from './adapters.js';

/** Rows as stored: provider ids are the stored ones (providerIds.ts), not the API's. */
export interface StoredBridgeMessage extends Omit<BridgeMessage, 'required_provider'> {
  required_provider?: StoredBridgeAllowedProvider | null;
  /** A campaign whose sites' sessions are dropped at the end of each visit (RESPOK's). */
  discard_session?: boolean | null;
}

export interface LeasedContact extends Omit<BridgeContact, 'provider'> {
  provider: StoredBridgeProvider;
  app_id: string;
  owner_id: string;
  workspace_id: string;
  generation: number;
  session_envelope: SecretEnvelope | null;
  identity: BridgeIdentity;
  allowed_providers: StoredBridgeAllowedProvider[];
  check_requested_at?: Date | string | null;
  checked_at?: Date | string | null;
  /** The workspace's sending route (owner, 2026-12-21). */
  egress_route?: BridgeEgressRoute;
}

/**
 * Where a workspace's visits leave from: this server (Iran as a fallback for
 * sites that do not answer abroad), only the Iran relay, or only the owner's
 * Mac (`deploy/bridge-mac-route/`).
 */
export type BridgeEgressRoute = 'auto' | 'iran' | 'mac';
/** Which forced routes can carry a visit right now. */
export interface RouteAvailability { iran: boolean; mac: boolean }

/** Whether the inbox asked for this site's replies since the worker last visited it. */
export function replyCheckPending(contact: Pick<LeasedContact, 'check_requested_at' | 'checked_at'>) {
  if (!contact.check_requested_at) return false;
  return !contact.checked_at || new Date(contact.checked_at).getTime() < new Date(contact.check_requested_at).getTime();
}


// No later batch row becomes eligible until every earlier attempt is terminal.
const batchEligible = `(m.batch_id IS NULL OR (
  EXISTS(SELECT 1 FROM widget_bridge_batches b WHERE b.id=m.batch_id AND b.status='running'
    AND m.batch_position<=b.approved_through AND b.next_send_at<=now())
  AND NOT EXISTS(SELECT 1 FROM widget_bridge_messages earlier WHERE earlier.batch_id=m.batch_id
    AND earlier.batch_position<m.batch_position AND earlier.delivery IN ('queued','preparing','dispatching'))
))`;
const readyBatch = `EXISTS(SELECT 1 FROM widget_bridge_messages m WHERE m.contact_id=c.id
  AND m.batch_id IS NOT NULL AND m.delivery IN ('queued','preparing','dispatching') AND ${batchEligible})`;

/** Failed sites in a row that pause a batch for review. */
export const BATCH_FAILURE_BRAKE = 5;
/**
 * The same for an automatic campaign (a whole list, owner 2026-12-18: "send
 * in any case"): dead or widget-less sites often come in a row there, so only
 * a long run, which points at the worker or its network, pauses it.
 */
export const AUTO_BATCH_FAILURE_BRAKE = 25;
/** An automatic campaign: every site approved at once, no review between them. */
const autoBatch = (b: string) => `${b}.auto`;

// The inbox asked for this site's replies and the worker has not been there since.
const checkPending = `(c.check_requested_at IS NOT NULL AND (c.checked_at IS NULL OR c.checked_at<c.check_requested_at))`;
// A message the admin wrote in the inbox, waiting to be sent or left half way
// by a visit that never ended (recover() settles it on the next one).
const manualQueued = `EXISTS(SELECT 1 FROM widget_bridge_messages m WHERE m.contact_id=c.id AND m.batch_id IS NULL
  AND m.delivery IN ('queued','preparing','dispatching'))`;
/**
 * A site is visited only for work: a campaign message that is due, a message
 * written in the inbox, a reply check the inbox asked for, or a site just
 * added by hand that has never connected. The worker no
 * longer stays on sites to listen for replies.
 */
// A site added by hand is visited once to connect (fill in the details).
const newSite = `(c.session_envelope IS NULL AND c.last_error IS NULL AND NOT EXISTS(SELECT 1 FROM widget_bridge_messages m WHERE m.contact_id=c.id))`;
const hasWork = `(${checkPending} OR (c.next_poll_at<=now() AND (${readyBatch} OR ${manualQueued} OR ${newSite})))`;
/**
 * Whose turn it is. A reply check goes first, then what a person did in the
 * panel (a message written in the inbox, a site added by hand: the only other
 * reasons to be here), then the next campaign site: a campaign without waits
 * always has one due and runs for days. A site whose last visit failed keeps
 * its message and is tried again, but the campaign goes first for ten minutes,
 * so a dead site never takes every other visit.
 * One expression, so `readyBatch` is planned once here: with a whole list
 * queued a second copy makes every claim seconds slower.
 */
const turn = `CASE WHEN ${checkPending} THEN 3 WHEN ${readyBatch} THEN 1
  WHEN c.last_error IS NULL OR c.next_poll_at<=now()-interval '10 minutes' THEN 2 ELSE 0 END`;

export class BridgeStore {
  constructor(private readonly db: Queryable, readonly appId: string, readonly workerId: string) {}
  /**
   * A workspace whose chosen route is down (the Mac off, no Iran relay) is
   * skipped, not failed: its sites wait until the route is back.
   */
  async claim(routes: RouteAvailability = { iran: false, mac: false }): Promise<LeasedContact | null> {
    const { rows } = await this.db.query<LeasedContact>(`WITH candidate AS (
      SELECT c.id FROM widget_bridge_contacts c JOIN widget_bridge_settings s USING(app_id,owner_id,workspace_id)
      WHERE c.app_id=$1 AND c.enabled AND s.enabled AND NOT c.deleting
        AND (s.egress_route='auto' OR (s.egress_route='iran' AND $3) OR (s.egress_route='mac' AND $4))
        AND (c.lease_until IS NULL OR c.lease_until<now()) AND ${hasWork}
      ORDER BY ${turn} DESC,c.next_poll_at,c.created_at FOR UPDATE OF c SKIP LOCKED LIMIT 1
    ) UPDATE widget_bridge_contacts c SET lease_owner=$2,lease_until=now()+interval '45 seconds',
      status='connecting',last_error=NULL FROM candidate,widget_bridge_settings s
      WHERE c.id=candidate.id AND s.app_id=c.app_id AND s.owner_id=c.owner_id AND s.workspace_id=c.workspace_id
      RETURNING c.*,s.identity,s.allowed_providers,s.egress_route`, [this.appId, this.workerId, routes.iran, routes.mac]);
    return rows[0] || null;
  }
  /** What the panel shows for each forced route ('iran', 'mac'), written every few seconds. */
  async reportRoutes(routes: RouteAvailability) {
    await this.db.query(`INSERT INTO widget_bridge_routes(app_id,route,available,checked_at)
      VALUES($1,'iran',$2,now()),($1,'mac',$3,now())
      ON CONFLICT(app_id,route) DO UPDATE SET available=EXCLUDED.available,checked_at=EXCLUDED.checked_at`,
      [this.appId, routes.iran, routes.mac]);
  }
  async hasWaiting() {
    const { rows } = await this.db.query<{ waiting: boolean }>(`SELECT EXISTS(
      SELECT 1 FROM widget_bridge_contacts c JOIN widget_bridge_settings s USING(app_id,owner_id,workspace_id)
      WHERE c.app_id=$1 AND c.enabled AND s.enabled AND NOT c.deleting
        AND (c.lease_until IS NULL OR c.lease_until<now()) AND ${hasWork}
    ) AS waiting`, [this.appId]);
    return rows[0]?.waiting === true;
  }
  async alive(contact: LeasedContact) {
    const { rows } = await this.db.query(`UPDATE widget_bridge_contacts c
      SET lease_until=now()+interval '45 seconds',last_seen_at=now()
      FROM widget_bridge_settings s WHERE c.id=$1 AND c.app_id=$2 AND c.lease_owner=$3 AND c.generation=$4
        AND c.lease_until>now() AND c.enabled AND NOT c.deleting
        AND s.app_id=c.app_id AND s.owner_id=c.owner_id AND s.workspace_id=c.workspace_id AND s.enabled
      RETURNING c.id`, [contact.id, this.appId, this.workerId, contact.generation]);
    return rows.length > 0;
  }
  async recover(contact: LeasedContact) {
    await this.db.query(`WITH recovered AS (UPDATE widget_bridge_messages SET
      delivery=CASE WHEN delivery='dispatching' THEN 'uncertain' ELSE 'queued' END,
      error=CASE WHEN delivery='dispatching' THEN 'worker_interrupted' ELSE NULL END
      WHERE contact_id=$1 AND delivery IN ('preparing','dispatching')
        AND EXISTS(SELECT 1 FROM widget_bridge_contacts WHERE id=$1 AND app_id=$2 AND lease_owner=$3 AND generation=$4 AND lease_until>now()) RETURNING batch_id,delivery
    ) UPDATE widget_bridge_batches SET status='paused',review_version=review_version+1,
      next_send_at=now()+interval_seconds*interval '1 second'
      WHERE status='running' AND NOT ${autoBatch('widget_bridge_batches')} AND id IN (SELECT batch_id FROM recovered WHERE delivery='uncertain')`,
      [contact.id, this.appId, this.workerId, contact.generation]);
  }
  // An imported batch can refer to a contact created with automatic detection.
  // Resolve its requested provider before a widget gets any visitor details.
  // sendNext checks the actual message and adapter again just before dispatch.
  async visitProvider(contact: LeasedContact): Promise<StoredBridgeProvider> {
    const { rows } = await this.db.query<{ required_provider: StoredBridgeAllowedProvider | null }>(`SELECT
      (SELECT m.required_provider FROM widget_bridge_messages m
        WHERE m.contact_id=c.id AND m.delivery IN ('queued','preparing','dispatching') AND ${batchEligible}
        ORDER BY CASE WHEN m.delivery='queued' THEN 1 ELSE 0 END,m.created_at,m.id LIMIT 1) AS required_provider
      FROM widget_bridge_contacts c JOIN widget_bridge_settings s USING(app_id,owner_id,workspace_id)
      WHERE c.id=$1 AND c.app_id=$2 AND c.lease_owner=$3 AND c.generation=$4 AND c.lease_until>now()
        AND c.enabled AND s.enabled AND NOT c.deleting AND ${hasWork}`,
      [contact.id, this.appId, this.workerId, contact.generation]);
    if (!rows.length) throw new Error('connection_stopped');
    const required = rows[0].required_provider;
    if (required && contact.provider !== 'auto' && required !== contact.provider) throw new Error('widget_provider_mismatch');
    return required ?? contact.provider;
  }
  async next(contact: LeasedContact): Promise<StoredBridgeMessage | null> {
    const { rows } = await this.db.query<StoredBridgeMessage>(`WITH pending AS (
      SELECT m.id FROM widget_bridge_messages m JOIN widget_bridge_contacts c ON c.id=m.contact_id
      JOIN widget_bridge_settings s USING(app_id,owner_id,workspace_id)
      WHERE m.contact_id=$1 AND m.delivery='queued' AND c.app_id=$2 AND c.lease_owner=$3
        AND c.generation=$4 AND c.lease_until>now() AND c.enabled AND s.enabled AND NOT c.deleting
        AND ${batchEligible}
      ORDER BY m.created_at,m.id FOR UPDATE OF m SKIP LOCKED LIMIT 1
    ) UPDATE widget_bridge_messages m SET delivery='preparing' FROM pending WHERE m.id=pending.id
      RETURNING m.*,(SELECT b.discard_session FROM widget_bridge_batches b WHERE b.id=m.batch_id) AS discard_session`,
    [contact.id, this.appId, this.workerId, contact.generation]);
    return rows[0] || null;
  }
  async dispatch(contact: LeasedContact, message: StoredBridgeMessage): Promise<boolean> {
    const { rows } = await this.db.query(`UPDATE widget_bridge_messages m SET delivery='dispatching'
      FROM widget_bridge_contacts c,widget_bridge_settings s WHERE m.id=$1 AND m.delivery='preparing'
      AND c.id=m.contact_id AND c.id=$2 AND c.app_id=$3 AND c.lease_owner=$4 AND c.generation=$5
      AND c.enabled AND NOT c.deleting AND c.lease_until>now()
      AND s.app_id=c.app_id AND s.owner_id=c.owner_id AND s.workspace_id=c.workspace_id AND s.enabled AND ${batchEligible} RETURNING m.id`,
      [message.id, contact.id, this.appId, this.workerId, contact.generation]);
    return rows.length > 0;
  }
  /** Back to the queue: the route went away before anything was sent. */
  async requeue(contact: LeasedContact, message: StoredBridgeMessage) {
    await this.db.query(`UPDATE widget_bridge_messages m SET delivery='queued',error=NULL FROM widget_bridge_contacts c
      WHERE m.id=$1 AND m.delivery='preparing' AND c.id=m.contact_id AND c.id=$2 AND c.app_id=$3 AND c.lease_owner=$4 AND c.generation=$5`,
      [message.id, contact.id, this.appId, this.workerId, contact.generation]);
  }
  async finish(contact: LeasedContact, message: StoredBridgeMessage, delivery: 'sent' | 'failed' | 'uncertain', error: string | null = null) {
    await this.db.query(`WITH finished AS (UPDATE widget_bridge_messages m SET delivery=$1,error=$2,
      delivered_at=CASE WHEN $1 IN ('sent','uncertain') THEN now() ELSE NULL END FROM widget_bridge_contacts c
      WHERE m.id=$3 AND c.id=m.contact_id AND c.id=$4 AND c.app_id=$5 AND c.lease_owner=$6 AND c.generation=$7
      AND m.delivery IN ('preparing','dispatching') RETURNING m.batch_id
    ) UPDATE widget_bridge_batches SET next_send_at=now()+interval_seconds*interval '1 second',
      status=CASE WHEN $1='uncertain' AND NOT ${autoBatch('widget_bridge_batches')} THEN 'paused' ELSE status END,
      review_version=review_version+CASE WHEN $1='uncertain' AND NOT ${autoBatch('widget_bridge_batches')} THEN 1 ELSE 0 END
      WHERE status='running' AND id IN (SELECT batch_id FROM finished)`, [delivery, error, message.id, contact.id, this.appId, this.workerId, contact.generation]);
    if (delivery === 'failed') await this.brakeFailingBatches();
  }
  async receive(contact: LeasedContact, messages: RemoteMessage[]) {
    if (!messages.length) return;
    const unique = [...new Map(messages.map(message => [message.key, { ...message, aiLabel: explicitAiResponder(message.aiLabel) }])).values()].slice(0, 200);
    await this.db.query(`WITH received AS (INSERT INTO widget_bridge_messages(contact_id,direction,body,delivery,dedupe_key,ai_label,created_at)
      SELECT c.id,'inbound',incoming.item->>'body','received',incoming.item->>'key',incoming.item->>'aiLabel',
        statement_timestamp()+incoming.ordinality*interval '1 microsecond'
      FROM jsonb_array_elements($1::jsonb) WITH ORDINALITY AS incoming(item,ordinality),
        widget_bridge_contacts c,widget_bridge_settings s
      WHERE c.id=$2 AND c.app_id=$3 AND c.lease_owner=$4 AND c.generation=$5 AND c.lease_until>now()
        AND c.enabled AND NOT c.deleting AND s.app_id=c.app_id AND s.owner_id=c.owner_id AND s.workspace_id=c.workspace_id AND s.enabled
        AND length(incoming.item->>'body') BETWEEN 1 AND 4000
      ORDER BY incoming.ordinality
      ON CONFLICT(contact_id,direction,dedupe_key) DO UPDATE SET body=EXCLUDED.body
      WHERE widget_bridge_messages.body<>EXCLUDED.body RETURNING contact_id,ai_label
    ) UPDATE widget_bridge_contacts c SET ai_replied_at=now(),
      ai_reply_label=(SELECT ai_label FROM received WHERE ai_label IS NOT NULL LIMIT 1),ai_reply_source='widget_label'
      WHERE c.id=$2 AND c.app_id=$3 AND c.lease_owner=$4 AND c.generation=$5 AND c.lease_until>now()
        AND c.ai_replied_at IS NULL AND EXISTS(SELECT 1 FROM received WHERE ai_label IS NOT NULL)
        AND EXISTS(SELECT 1 FROM widget_bridge_messages m WHERE m.contact_id=c.id AND m.direction='outbound'
          AND m.delivery IN ('sent','dispatching','uncertain'))`,
    [JSON.stringify(unique), contact.id, this.appId, this.workerId, contact.generation]);
  }
  async saveSession(contact: LeasedContact, envelope: SecretEnvelope) {
    const { rows } = await this.db.query(`UPDATE widget_bridge_contacts SET session_envelope=$1::jsonb,status='connected'
      WHERE id=$2 AND app_id=$3 AND lease_owner=$4 AND generation=$5 AND enabled AND NOT deleting AND lease_until>now() RETURNING id`,
      [JSON.stringify(envelope), contact.id, this.appId, this.workerId, contact.generation]);
    if (!rows.length) throw new Error('connection_stopped');
  }
  /**
   * Ends this worker's visit. Its reply check is done when the replies were
   * read or the site failed; `checkDone` false (the visit was cut short, no
   * fault of the site) keeps it asked for, as does a check asked for only
   * after the visit had started, or one whose visit a settings change ended.
   */
  async release(contact: LeasedContact, error: string | null, checkDone = true) {
    const needsAttention = error !== null && ['widget_provider_mismatch','manual_action_required','prechat_incomplete',
      'unsupported_widget','widget_not_found','ambiguous_widget','tidio_script_missing',
      'identity_required','composer_unavailable','provider_not_allowed','provider_site_blocked'].includes(error);
    // Even if configuration changed, release OUR lease. Never erase a newer
    // worker's lease or revive a deleted/disabled session.
    // A campaign message fails with the visit only in its turn (or when the
    // site is turned off, so it never gets one): a reply check that failed
    // leaves it queued. An inbox message waits for the next visit.
    await this.db.query(`WITH released AS (UPDATE widget_bridge_contacts SET lease_owner=NULL,lease_until=NULL,
      enabled=CASE WHEN generation=$4 AND $7 THEN false ELSE enabled END,
      next_poll_at=now()+CASE WHEN $6 IN ('tawk_offline','widget_load_timeout','tidio_not_ready','tidio_no_panel','tidio_script_failed',
        'unsupported_widget','identity_required','ambiguous_widget','widget_offline','widget_disabled','verification_required') THEN interval '5 minutes' ELSE interval '30 seconds' END,
      status=CASE WHEN generation=$4 THEN $5 ELSE status END,
      checked_at=CASE WHEN generation=$4 AND $8 THEN now() ELSE checked_at END,
      last_error=CASE WHEN generation=$4 THEN $6 ELSE last_error END
      WHERE id=$1 AND app_id=$2 AND lease_owner=$3 RETURNING id,generation
    ), failed AS (UPDATE widget_bridge_messages m SET delivery=CASE WHEN m.delivery='dispatching' THEN 'uncertain' ELSE 'failed' END,error=$6
      WHERE m.contact_id IN (SELECT id FROM released WHERE generation=$4) AND $6::text IS NOT NULL
      AND (m.delivery='dispatching' OR (m.batch_id IS NOT NULL AND (m.delivery='preparing' OR (m.delivery='queued' AND ($7 OR ${batchEligible})))))
      RETURNING m.batch_id,m.delivery
    ) UPDATE widget_bridge_batches SET
      status=CASE WHEN id IN (SELECT batch_id FROM failed WHERE delivery='uncertain') AND NOT ${autoBatch('widget_bridge_batches')} THEN 'paused' ELSE status END,
      review_version=review_version+CASE WHEN id IN (SELECT batch_id FROM failed WHERE delivery='uncertain') AND NOT ${autoBatch('widget_bridge_batches')} THEN 1 ELSE 0 END,
      next_send_at=now()+interval_seconds*interval '1 second'
      WHERE status='running' AND id IN (SELECT batch_id FROM failed)`,
      [contact.id, this.appId, this.workerId, contact.generation, error ? 'error' : 'idle', error, needsAttention,
        checkDone && replyCheckPending(contact)]);
    if (error) await this.brakeFailingBatches();
  }
  /**
   * A site where nothing was sent (dead, offline, no widget) no longer stops a
   * batch: the next site follows. Only a run of failures in a row, which
   * points at the worker or its network rather than the sites, pauses it. The
   * run is counted over the sites before the next one, from where a person last
   * continued the campaign (`brake_from`).
   */
  async brakeFailingBatches() {
    await this.db.query(`UPDATE widget_bridge_batches b SET status='paused',review_version=review_version+1
      FROM (SELECT b2.id,CASE WHEN ${autoBatch('b2')} THEN $3::int ELSE $2::int END AS brake,
          (SELECT min(p.batch_position) FROM widget_bridge_messages p WHERE p.batch_id=b2.id
            AND p.delivery IN ('queued','preparing','dispatching')) AS next_position
        FROM widget_bridge_batches b2 WHERE b2.app_id=$1 AND b2.status='running') r
      WHERE b.id=r.id AND (SELECT count(*) FILTER (WHERE t.delivery='failed') FROM (
        SELECT m.delivery FROM widget_bridge_messages m WHERE m.batch_id=b.id AND m.delivery IN ('sent','uncertain','failed')
          AND m.batch_position>b.brake_from AND (r.next_position IS NULL OR m.batch_position<r.next_position)
        ORDER BY m.batch_position DESC LIMIT r.brake) t)>=r.brake`, [this.appId, BATCH_FAILURE_BRAKE, AUTO_BATCH_FAILURE_BRAKE]);
  }
  /** Whether a Super Admin of this contact's inbox is watching the live view now. */
  async liveWatched(contact: LeasedContact) {
    const { rows } = await this.db.query<{ watched: boolean }>(`SELECT EXISTS(SELECT 1 FROM widget_bridge_live
      WHERE app_id=$1 AND owner_id=$2 AND workspace_id=$3 AND watch_until>now()) AS watched`,
      [this.appId, contact.owner_id, contact.workspace_id]);
    return rows[0]?.watched === true;
  }
  /** Overwrites the inbox's one live frame, only while watched and while this worker holds the lease. */
  async saveFrame(contact: LeasedContact, step: string, frame: Buffer | null) {
    await this.db.query(`UPDATE widget_bridge_live l SET contact_id=c.id,url=c.url,step=$5,
      frame=COALESCE($6::bytea,CASE WHEN l.contact_id=c.id THEN l.frame END),captured_at=now()
      FROM widget_bridge_contacts c WHERE l.app_id=$1 AND l.owner_id=$2 AND l.workspace_id=$3 AND l.watch_until>now()
        AND c.id=$4 AND c.app_id=l.app_id AND c.lease_owner=$7 AND c.lease_until>now()`,
      [this.appId, contact.owner_id, contact.workspace_id, contact.id, step, frame, this.workerId]);
  }
  /** Drops the live frame when this contact's session ends. */
  async clearFrame(contact: LeasedContact) {
    await this.db.query(`UPDATE widget_bridge_live SET contact_id=NULL,url=NULL,step=NULL,frame=NULL,captured_at=NULL
      WHERE app_id=$1 AND owner_id=$2 AND workspace_id=$3 AND contact_id=$4`,
      [this.appId, contact.owner_id, contact.workspace_id, contact.id]);
  }
  async yieldForBatch(contact: LeasedContact) {
    const { rows } = await this.db.query<{ waiting: boolean }>(`SELECT EXISTS(
      SELECT 1 FROM widget_bridge_contacts c JOIN widget_bridge_settings s USING(app_id,owner_id,workspace_id)
      WHERE c.app_id=$1 AND c.id<>$2 AND c.enabled AND s.enabled AND NOT c.deleting
        AND (c.lease_until IS NULL OR c.lease_until<now()) AND ${readyBatch}
    ) AND NOT EXISTS(SELECT 1 FROM widget_bridge_messages m WHERE m.contact_id=$2
      AND m.delivery IN ('queued','preparing','dispatching') AND ${batchEligible}) AS waiting`, [this.appId,contact.id]);
    return rows[0]?.waiting === true;
  }
  async reap() {
    // Nobody watching for a minute: no frame is kept.
    await this.db.query(`UPDATE widget_bridge_live SET contact_id=NULL,url=NULL,step=NULL,frame=NULL,captured_at=NULL
      WHERE app_id=$1 AND frame IS NOT NULL AND watch_until<now()-interval '1 minute'`, [this.appId]);
    await this.db.query(`UPDATE widget_bridge_contacts SET status='idle' WHERE app_id=$1
      AND lease_until<now() AND status IN ('connecting','connected')`, [this.appId]);
    // Can finish deletions with no worker/browser still holding a lease.
    await this.db.query(`DELETE FROM widget_bridge_contacts WHERE app_id=$1 AND deleting
      AND (lease_until IS NULL OR lease_until<now())`, [this.appId]);
    await this.db.query(`DELETE FROM widget_bridge_settings s WHERE app_id=$1 AND deleting
      AND NOT EXISTS(SELECT 1 FROM widget_bridge_contacts c WHERE c.app_id=s.app_id AND c.owner_id=s.owner_id AND c.workspace_id=s.workspace_id)`, [this.appId]);
    await this.db.query(`UPDATE widget_bridge_messages m SET delivery=CASE WHEN m.delivery='dispatching' THEN 'uncertain' ELSE 'cancelled' END,
      error='connection_stopped' FROM widget_bridge_contacts c,widget_bridge_settings s
      WHERE c.id=m.contact_id AND c.app_id=$1 AND s.app_id=c.app_id AND s.owner_id=c.owner_id AND s.workspace_id=c.workspace_id
      AND (NOT c.enabled OR NOT s.enabled OR c.deleting) AND m.delivery IN ('queued','preparing','dispatching')`, [this.appId]);
    await this.db.query(`UPDATE widget_bridge_batches b SET status='completed' WHERE b.app_id=$1 AND b.status IN ('running','paused')
      AND NOT EXISTS(SELECT 1 FROM widget_bridge_messages m WHERE m.batch_id=b.id
        AND m.delivery IN ('queued','preparing','dispatching'))`, [this.appId]);
    await this.db.query(`UPDATE widget_bridge_batches b SET status='paused',review_version=review_version+1
      WHERE b.app_id=$1 AND b.status='running'
      AND EXISTS(SELECT 1 FROM widget_bridge_messages m WHERE m.batch_id=b.id AND m.delivery='queued')
      AND NOT EXISTS(SELECT 1 FROM widget_bridge_messages m WHERE m.batch_id=b.id
        AND m.batch_position<=b.approved_through AND m.delivery IN ('queued','preparing','dispatching'))`, [this.appId]);
  }
}
