-- Run ONLY against the dedicated Widget Bridge database, never either app DB.
-- No foreign keys, triggers or migrations are added to WebYar/RESPOK.
BEGIN;
CREATE TABLE IF NOT EXISTS widget_bridge_settings (
  app_id text NOT NULL,
  owner_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  enabled boolean NOT NULL DEFAULT false,
  deleting boolean NOT NULL DEFAULT false,
  identity jsonb NOT NULL DEFAULT '{}',
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (app_id, owner_id, workspace_id)
);
CREATE TABLE IF NOT EXISTS widget_bridge_contacts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  app_id text NOT NULL,
  owner_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  url text NOT NULL CHECK (length(url) <= 2048),
  provider text NOT NULL DEFAULT 'auto',
  selectors jsonb NOT NULL DEFAULT '{}',
  enabled boolean NOT NULL DEFAULT false,
  deleting boolean NOT NULL DEFAULT false,
  generation integer NOT NULL DEFAULT 1,
  status text NOT NULL DEFAULT 'idle',
  last_error text,
  session_envelope jsonb,
  lease_owner uuid,
  lease_until timestamptz,
  next_poll_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (app_id, owner_id, workspace_id, url),
  FOREIGN KEY (app_id, owner_id, workspace_id)
    REFERENCES widget_bridge_settings (app_id, owner_id, workspace_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS widget_bridge_contacts_scope
  ON widget_bridge_contacts (app_id, owner_id, workspace_id, created_at DESC);
CREATE INDEX IF NOT EXISTS widget_bridge_contacts_poll
  ON widget_bridge_contacts (next_poll_at) WHERE enabled AND NOT deleting;
CREATE INDEX IF NOT EXISTS widget_bridge_contacts_cleanup
  ON widget_bridge_contacts (lease_until) WHERE deleting;
CREATE TABLE IF NOT EXISTS widget_bridge_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  contact_id uuid NOT NULL REFERENCES widget_bridge_contacts(id) ON DELETE CASCADE,
  direction text NOT NULL CHECK (direction IN ('inbound','outbound')),
  body text NOT NULL CHECK (length(body) BETWEEN 1 AND 4000),
  delivery text NOT NULL CHECK (delivery IN ('queued','preparing','dispatching','sent','received','failed','uncertain','cancelled')),
  dedupe_key text NOT NULL,
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (contact_id, direction, dedupe_key)
);
CREATE INDEX IF NOT EXISTS widget_bridge_messages_thread
  ON widget_bridge_messages (contact_id, created_at DESC, id);
CREATE INDEX IF NOT EXISTS widget_bridge_messages_outbox
  ON widget_bridge_messages (contact_id, created_at) WHERE delivery = 'queued';
-- Access is backend/worker only. No authenticated/anon browser role grants.
ALTER TABLE widget_bridge_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE widget_bridge_contacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE widget_bridge_messages ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON widget_bridge_settings, widget_bridge_contacts, widget_bridge_messages FROM PUBLIC;
COMMIT;

-- Re-runnable upgrades for the optional bridge database only.
BEGIN;
ALTER TABLE widget_bridge_settings ADD COLUMN IF NOT EXISTS allowed_providers jsonb NOT NULL
  DEFAULT '["webyar","crisp","raychat","goftino","custom"]';
CREATE TABLE IF NOT EXISTS widget_bridge_batches (
  id uuid PRIMARY KEY,
  app_id text NOT NULL,
  owner_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  body text NOT NULL CHECK (length(body) BETWEEN 1 AND 2000),
  sites jsonb NOT NULL,
  request_hash text NOT NULL,
  status text NOT NULL DEFAULT 'running' CHECK (status IN ('running','completed','cancelled')),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (app_id,owner_id,workspace_id)
    REFERENCES widget_bridge_settings(app_id,owner_id,workspace_id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS widget_bridge_batches_active
  ON widget_bridge_batches(app_id,owner_id,workspace_id) WHERE status='running';
ALTER TABLE widget_bridge_messages ADD COLUMN IF NOT EXISTS batch_id uuid
  REFERENCES widget_bridge_batches(id) ON DELETE CASCADE;
ALTER TABLE widget_bridge_messages ADD COLUMN IF NOT EXISTS batch_position integer;
CREATE UNIQUE INDEX IF NOT EXISTS widget_bridge_messages_batch_position
  ON widget_bridge_messages(batch_id,batch_position) WHERE batch_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS widget_bridge_messages_batch_pending
  ON widget_bridge_messages(batch_id,batch_position) WHERE delivery IN ('queued','preparing','dispatching');
ALTER TABLE widget_bridge_batches ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON widget_bridge_batches FROM PUBLIC;
COMMIT;

-- Pacing and explicit approval between small rounds.
BEGIN;
ALTER TABLE widget_bridge_settings ADD COLUMN IF NOT EXISTS round_size integer NOT NULL DEFAULT 1 CHECK (round_size BETWEEN 1 AND 50);
ALTER TABLE widget_bridge_settings ADD COLUMN IF NOT EXISTS interval_seconds integer NOT NULL DEFAULT 30 CHECK (interval_seconds BETWEEN 5 AND 3600);
ALTER TABLE widget_bridge_batches ADD COLUMN IF NOT EXISTS round_size integer NOT NULL DEFAULT 1;
ALTER TABLE widget_bridge_batches ADD COLUMN IF NOT EXISTS interval_seconds integer NOT NULL DEFAULT 30;
ALTER TABLE widget_bridge_batches ADD COLUMN IF NOT EXISTS approved_through integer NOT NULL DEFAULT 1;
ALTER TABLE widget_bridge_batches ADD COLUMN IF NOT EXISTS next_send_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE widget_bridge_batches ADD COLUMN IF NOT EXISTS review_version integer NOT NULL DEFAULT 0;
ALTER TABLE widget_bridge_batches DROP CONSTRAINT IF EXISTS widget_bridge_batches_status_check;
ALTER TABLE widget_bridge_batches ADD CONSTRAINT widget_bridge_batches_status_check CHECK (status IN ('running','paused','completed','cancelled'));
DROP INDEX IF EXISTS widget_bridge_batches_active;
CREATE UNIQUE INDEX widget_bridge_batches_active ON widget_bridge_batches(app_id,owner_id,workspace_id) WHERE status IN ('running','paused');
COMMIT;

-- Follow-up classification belongs only to the optional bridge database.
BEGIN;
ALTER TABLE widget_bridge_contacts ADD COLUMN IF NOT EXISTS ai_replied_at timestamptz;
ALTER TABLE widget_bridge_contacts ADD COLUMN IF NOT EXISTS ai_reply_label text;
ALTER TABLE widget_bridge_contacts ADD COLUMN IF NOT EXISTS ai_reply_source text CHECK (ai_reply_source IN ('widget_label','manual'));
ALTER TABLE widget_bridge_messages ADD COLUMN IF NOT EXISTS ai_label text;
CREATE INDEX IF NOT EXISTS widget_bridge_contacts_ai_followup
  ON widget_bridge_contacts(app_id,owner_id,workspace_id,created_at DESC,id DESC)
  WHERE ai_replied_at IS NOT NULL AND NOT deleting;
COMMIT;

-- Provider-specific and shared saved lists stay in the dedicated database.
BEGIN;
ALTER TABLE widget_bridge_settings ADD COLUMN IF NOT EXISTS site_lists jsonb NOT NULL DEFAULT '{}';
ALTER TABLE widget_bridge_messages ADD COLUMN IF NOT EXISTS required_provider text
  CHECK (required_provider IN ('webyar','crisp','raychat','goftino','custom'));
COMMIT;

-- Imported website directories (e.g. Enamad), one list per chat widget found
-- on each site. App-wide, not per workspace: whether a site was messaged is
-- read from the selected workspace's own contacts and messages, never stored
-- here, so it cannot drift from what the worker actually did.
BEGIN;
CREATE TABLE IF NOT EXISTS widget_bridge_directory_sites (
  app_id text NOT NULL,
  list_key text NOT NULL CHECK (list_key ~ '^[a-z0-9][a-z0-9-]{0,39}$'),
  list_label text NOT NULL CHECK (length(list_label) BETWEEN 1 AND 80),
  domain text NOT NULL CHECK (domain ~ '^[a-z0-9][a-z0-9.-]{0,252}$'),
  url text NOT NULL CHECK (url = 'https://' || domain || '/'),
  source text NOT NULL DEFAULT 'enamad' CHECK (source ~ '^[a-z0-9-]{1,40}$'),
  widgets text[] NOT NULL DEFAULT '{}',
  imported_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (app_id, list_key, domain)
);
ALTER TABLE widget_bridge_directory_sites ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON widget_bridge_directory_sites FROM PUBLIC;
COMMIT;

-- A default message per imported list: preparing the list fills the batch
-- draft's message with it. Editable in the panel; sending still needs Start.
BEGIN;
CREATE TABLE IF NOT EXISTS widget_bridge_directory_messages (
  app_id text NOT NULL,
  list_key text NOT NULL CHECK (list_key ~ '^[a-z0-9][a-z0-9-]{0,39}$'),
  body text NOT NULL CHECK (length(body) BETWEEN 1 AND 2000),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (app_id, list_key)
);
ALTER TABLE widget_bridge_directory_messages ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON widget_bridge_directory_messages FROM PUBLIC;
COMMIT;

-- Live view: while a Super Admin watches (the panel renews watch_until), the
-- worker overwrites ONE latest frame of its browser page per inbox, with the
-- step it is on. No history: a new frame replaces the last; the worker clears
-- it when its session ends, and the reaper once nobody has watched for a minute.
BEGIN;
CREATE TABLE IF NOT EXISTS widget_bridge_live (
  app_id text NOT NULL,
  owner_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  watch_until timestamptz NOT NULL DEFAULT now(),
  contact_id uuid,
  url text CHECK (length(url) <= 2048),
  step text CHECK (step ~ '^[a-z_]{1,40}$'),
  frame bytea CHECK (octet_length(frame) <= 1500000),
  captured_at timestamptz,
  PRIMARY KEY (app_id, owner_id, workspace_id),
  FOREIGN KEY (app_id, owner_id, workspace_id)
    REFERENCES widget_bridge_settings (app_id, owner_id, workspace_id) ON DELETE CASCADE
);
ALTER TABLE widget_bridge_live ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON widget_bridge_live FROM PUBLIC;
COMMIT;

-- When the widget confirmed an outbound message (sent) or the send ended with
-- an unknown result (uncertain). created_at is when it was queued, which for a
-- batch can be hours earlier; the inbox shows this time.
BEGIN;
ALTER TABLE widget_bridge_messages ADD COLUMN IF NOT EXISTS delivered_at timestamptz;
COMMIT;

-- Campaign link tracking: each link of a batch message becomes, for that one
-- site, <panel origin>/r/<token>. A person opening it counts a click and is
-- redirected to `target`; link previews and crawlers count apart (bot_hits).
-- Nothing about the visitor is stored: only counts and times.
BEGIN;
CREATE TABLE IF NOT EXISTS widget_bridge_links (
  token text PRIMARY KEY CHECK (token ~ '^[A-Za-z0-9]{12}$'),
  app_id text NOT NULL,
  owner_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  batch_id uuid NOT NULL REFERENCES widget_bridge_batches(id) ON DELETE CASCADE,
  batch_position integer NOT NULL CHECK (batch_position > 0),
  target text NOT NULL CHECK (length(target) <= 2048 AND target ~ '^https?://'),
  created_at timestamptz NOT NULL DEFAULT now(),
  clicks integer NOT NULL DEFAULT 0,
  bot_hits integer NOT NULL DEFAULT 0,
  first_click_at timestamptz,
  last_click_at timestamptz
);
CREATE INDEX IF NOT EXISTS widget_bridge_links_batch
  ON widget_bridge_links (batch_id, batch_position);
ALTER TABLE widget_bridge_links ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON widget_bridge_links FROM PUBLIC;
COMMIT;

-- Faster campaigns (2026-12-18): no wait between sites is allowed (0 s), so
-- the next site follows as soon as a send is confirmed.
BEGIN;
ALTER TABLE widget_bridge_settings DROP CONSTRAINT IF EXISTS widget_bridge_settings_interval_seconds_check;
ALTER TABLE widget_bridge_settings ADD CONSTRAINT widget_bridge_settings_interval_seconds_check
  CHECK (interval_seconds BETWEEN 0 AND 3600);
COMMIT;

-- Replies on demand (2026-12-18): the worker no longer stays on a site to
-- listen for replies. Opening a conversation in the inbox asks it to visit
-- that site once and read the widget's message list.
BEGIN;
ALTER TABLE widget_bridge_contacts ADD COLUMN IF NOT EXISTS check_requested_at timestamptz;
ALTER TABLE widget_bridge_contacts ADD COLUMN IF NOT EXISTS checked_at timestamptz;
COMMIT;

-- Automatic campaigns (2026-12-18): a campaign started or continued
-- automatically goes on past an uncertain send and pauses only after a long
-- run of failures (owner: "send in any case").
BEGIN;
ALTER TABLE widget_bridge_batches ADD COLUMN IF NOT EXISTS auto boolean NOT NULL DEFAULT false;
COMMIT;

-- The sending route (owner, 2026-12-21): a workspace's visits leave from this
-- server (Iran as a fallback, as before), only through the Iran relay, or only
-- through the owner's Mac (deploy/bridge-mac-route/). The worker writes which
-- forced route can carry a visit now; a workspace whose route is down waits.
BEGIN;
ALTER TABLE widget_bridge_settings ADD COLUMN IF NOT EXISTS egress_route text NOT NULL DEFAULT 'auto';
ALTER TABLE widget_bridge_settings DROP CONSTRAINT IF EXISTS widget_bridge_settings_egress_route_check;
ALTER TABLE widget_bridge_settings ADD CONSTRAINT widget_bridge_settings_egress_route_check
  CHECK (egress_route IN ('auto','iran','mac'));
CREATE TABLE IF NOT EXISTS widget_bridge_routes (
  app_id text NOT NULL,
  route text NOT NULL CHECK (route IN ('iran','mac')),
  available boolean NOT NULL,
  checked_at timestamptz NOT NULL,
  PRIMARY KEY (app_id, route)
);
ALTER TABLE widget_bridge_routes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON widget_bridge_routes FROM PUBLIC;
COMMIT;

-- Failures in a row are counted from the last review (2026-12-23): continuing
-- a paused campaign stores the position everything before was reviewed up to,
-- so the next failed site alone does not pause it again.
BEGIN;
ALTER TABLE widget_bridge_batches ADD COLUMN IF NOT EXISTS brake_from integer NOT NULL DEFAULT 0;
COMMIT;

-- Gapify, Chatwoot, Muchat, Tawk.to and Smartsupp (2026-12-24, sending only).
BEGIN;
ALTER TABLE widget_bridge_messages DROP CONSTRAINT IF EXISTS widget_bridge_messages_required_provider_check;
ALTER TABLE widget_bridge_messages ADD CONSTRAINT widget_bridge_messages_required_provider_check
  CHECK (required_provider IN ('webyar','crisp','raychat','goftino','gapify','chatwoot','muchat','tawk-to','smartsupp','custom','livechat','tidio','jivochat'));
ALTER TABLE widget_bridge_settings ALTER COLUMN allowed_providers
  SET DEFAULT '["webyar","crisp","raychat","goftino","gapify","chatwoot","muchat","tawk-to","smartsupp","custom"]';
COMMIT;

-- Respok read-only browser previews. One short-lived frame per inbox,
-- separate from contacts, visitor sessions and outbound messages.
BEGIN;
ALTER TABLE widget_bridge_settings ADD COLUMN IF NOT EXISTS visit_revision bigint NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS widget_bridge_previews (
  app_id text NOT NULL CHECK (app_id='respok'),
  owner_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  id uuid NOT NULL,
  provider text NOT NULL CHECK (provider IN ('crisp','chatwoot','tawk-to','smartsupp','livechat','tidio','jivochat')),
  url text NOT NULL CHECK (url ~ '^https://[a-z0-9.-]+/$' AND length(url) <= 2048),
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','ready','failed','stopped')),
  step text NOT NULL DEFAULT 'opening' CHECK (step IN ('opening','connecting','checking','ready','failed','stopped')),
  frame bytea CHECK (octet_length(frame) <= 1500000),
  captured_at timestamptz,
  error text CHECK (error ~ '^[a-z_]{1,64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now()+interval '90 seconds',
  worker_id text,
  PRIMARY KEY (app_id,owner_id,workspace_id),
  FOREIGN KEY (app_id,owner_id,workspace_id)
    REFERENCES widget_bridge_settings(app_id,owner_id,workspace_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS widget_bridge_preview_queue ON widget_bridge_previews(app_id,created_at) WHERE status='queued';
ALTER TABLE widget_bridge_previews ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON widget_bridge_previews FROM PUBLIC;
COMMIT;

-- Optional Respok batch privacy. This affects browser state and inbox
-- membership only. Message outcomes remain available for audit and deduplication.
BEGIN;
ALTER TABLE widget_bridge_batches ADD COLUMN IF NOT EXISTS discard_session boolean NOT NULL DEFAULT false;

-- Erase the encrypted browser state on release, including expired leases
-- recovered by the worker. Keep it during an active visit for crash recovery.
-- A release may precede the final message update within the same statement.
CREATE OR REPLACE FUNCTION public.widget_bridge_forget_batch_session()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public AS $privacy$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.widget_bridge_messages m
    JOIN public.widget_bridge_batches b ON b.id=m.batch_id
    WHERE m.contact_id=NEW.id AND m.direction='outbound' AND b.discard_session
      AND b.app_id=NEW.app_id AND b.owner_id=NEW.owner_id AND b.workspace_id=NEW.workspace_id
      AND (NEW.check_requested_at IS NULL OR NEW.check_requested_at<b.created_at)
      AND NOT EXISTS (
        SELECT 1 FROM public.widget_bridge_messages other
        LEFT JOIN public.widget_bridge_batches prior ON prior.id=other.batch_id
          AND prior.app_id=NEW.app_id AND prior.owner_id=NEW.owner_id AND prior.workspace_id=NEW.workspace_id
        WHERE other.contact_id=NEW.id AND other.batch_id IS DISTINCT FROM b.id
          AND (other.created_at>=b.created_at OR
            (other.delivery NOT IN ('cancelled','failed') AND NOT COALESCE(prior.discard_session,false)))
      )
  ) THEN
    NEW.session_envelope := NULL;
  END IF;
  RETURN NEW;
END;
$privacy$;
REVOKE ALL ON FUNCTION public.widget_bridge_forget_batch_session() FROM PUBLIC;
CREATE OR REPLACE TRIGGER widget_bridge_forget_batch_session
  BEFORE UPDATE OF lease_owner,status ON public.widget_bridge_contacts
  FOR EACH ROW WHEN (NEW.app_id='respok' AND NEW.session_envelope IS NOT NULL
    AND OLD.lease_owner IS NOT NULL AND (NEW.lease_owner IS NULL OR NEW.lease_until<=now()))
  EXECUTE FUNCTION public.widget_bridge_forget_batch_session();
COMMIT;

-- Only new Respok campaigns use the no-inbox policy. Direct conversations
-- and past batches keep their original retention settings.
BEGIN;
CREATE OR REPLACE FUNCTION public.widget_bridge_new_batch_privacy()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public AS $privacy$
BEGIN
  NEW.discard_session := true;
  RETURN NEW;
END;
$privacy$;
REVOKE ALL ON FUNCTION public.widget_bridge_new_batch_privacy() FROM PUBLIC;
CREATE OR REPLACE TRIGGER widget_bridge_new_batch_privacy
  BEFORE INSERT ON public.widget_bridge_batches
  FOR EACH ROW WHEN (NEW.app_id='respok')
  EXECUTE FUNCTION public.widget_bridge_new_batch_privacy();
COMMIT;

-- Respect a campaign's analytics opt-out even on already issued links.
-- Older redirect handlers rely on UPDATE ... RETURNING target. Suppressing
-- the row entirely would turn those URLs into 404s. Keep their prior totals.
BEGIN;
ALTER TABLE public.widget_bridge_batches
  ADD COLUMN IF NOT EXISTS record_link_clicks boolean NOT NULL DEFAULT true;

CREATE OR REPLACE FUNCTION public.widget_bridge_respect_link_privacy()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public AS $privacy$
BEGIN
  IF EXISTS (SELECT 1 FROM public.widget_bridge_batches b
    WHERE b.id=OLD.batch_id AND b.app_id=OLD.app_id AND b.owner_id=OLD.owner_id
      AND b.workspace_id=OLD.workspace_id AND NOT b.record_link_clicks) THEN
    NEW.clicks := OLD.clicks;
    NEW.bot_hits := OLD.bot_hits;
    NEW.first_click_at := OLD.first_click_at;
    NEW.last_click_at := OLD.last_click_at;
  END IF;
  RETURN NEW;
END;
$privacy$;
REVOKE ALL ON FUNCTION public.widget_bridge_respect_link_privacy() FROM PUBLIC;
CREATE OR REPLACE TRIGGER widget_bridge_respect_link_privacy
  BEFORE UPDATE OF clicks,bot_hits,first_click_at,last_click_at ON public.widget_bridge_links
  FOR EACH ROW WHEN (OLD.app_id='respok')
  EXECUTE FUNCTION public.widget_bridge_respect_link_privacy();
COMMIT;
