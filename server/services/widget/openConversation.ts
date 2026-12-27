/**
 * The conversation a visitor's message, or a guided flow, belongs to
 * (docs/visitor-widget/P3B.md §4.5): the one of theirs it goes on in, else a
 * new one. POST /message and the flows' hand-over go through both parts, so
 * that a visitor has one current conversation however they reach the team.
 *
 * What a caller checks first, because each answers a refusal in its own way:
 * the chat is open (chatGate.ts), and, only when nothing of theirs can take
 * the message, the month's conversations (services/billing/conversationLimit.ts).
 */
import type { Request, Response } from 'express';
import type { ServerConfig } from '../../config.js';
import type { ServiceClient } from '../../supabase.js';
import { recordConversationEvent } from '../conversationEvents.js';
import { INBOUND_REUSABLE_STATUSES } from '../conversationLifecycle.js';
import { ensureVisitorContact } from './anonymousContact.js';
import { issueContinuityCookieForContact, pinContactOnVisitorSessions } from './crossWidgetIdentity.js';
import { verifyConversationOwnership } from './security.js';
import { ticketsAreOn } from './tickets/gate.js';
import { isTicket } from './tickets/rows.js';
import { contactSaysWho, findVisitorContact } from './visitorContact.js';
import { inContactTurn } from './visitorContactDetails.js';
import {
  findLiveVisitorConversation, liveConversationForNextMessage, resolveVisitorConversationScope, WIDGET_CHANNEL_FILTER, type VisitorConversationScope,
} from './visitorConversations.js';
import { readVisitorCookie } from './visitorIdentity.js';

/**
 * The visitor's current session in this workspace, from the signed HttpOnly
 * `dvsid` cookie (never from a client-supplied id). The widget sends no
 * session_id on POST /message, so without this every widget conversation
 * was stored with visitor_session_id = NULL and the operator's presence
 * panel answered "unknown" for all of them.
 */
async function resolveCookieVisitorSessionId(
  supabase: ServiceClient,
  req: Request,
  workspaceId: string,
): Promise<string | null> {
  const visitorId = readVisitorCookie(req, workspaceId)?.v;
  if (!visitorId) return null;
  const { data, error } = await supabase
    .from('visitor_sessions')
    .select('id')
    .eq('workspace_id', workspaceId)
    .eq('visitor_id', visitorId)
    .order('last_seen_at', { ascending: false, nullsFirst: false })
    .limit(1)
    .maybeSingle();
  if (error) {
    console.warn('[widget] visitor session lookup failed:', error.message);
    return null;
  }
  return (data?.id as string | undefined) ?? null;
}

/** Whose message it is. */
export interface ConversationVisitor {
  config: ServerConfig;
  supabase: ServiceClient;
  req: Request;
  workspaceId: string;
  /** The SIGNED id (cookie or credential header), never one from a body. */
  signedVisitorId: string | null;
  /** A session the body named, once it is found to be theirs. */
  ownSessionId: string | null;
}

export type FoundConversation = { failed: true } | {
  failed?: false;
  /** The conversation named is a ticket of theirs that was closed: nothing is written, here or elsewhere (`tickets`). */
  closedTicket?: string;
  /** Null: a new one is needed. */
  convId: string | null;
  /** It is not the one asked for: the widget loads its history. */
  continued: boolean;
  /** No older conversation may be matched by who the visitor is. */
  wantsNext: boolean;
  /** The conversation named, when it already has its contact. */
  withContact: string | null;
};

/** Whether the message sent under this key is in the conversation. Throws when that cannot be read. */
async function holdsMessage(sb: ServiceClient, conversationId: string, clientMessageId: string | undefined): Promise<boolean> {
  if (!clientMessageId) return false;
  const { data, error } = await sb.from('conversation_messages').select('id')
    .eq('conversation_id', conversationId).filter('metadata->>client_message_id', 'eq', clientMessageId).limit(1).maybeSingle();
  if (error) throw new Error(`reading a message that was sent: ${error.message}`);
  return !!data;
}

/** The visitor's conversation that takes their next message, if there is one. Creates nothing. */
export async function findOpenConversation(
  visitor: ConversationVisitor,
  body: {
    conversation_id?: string | null;
    force_new_conversation?: boolean;
    client_message_id?: string;
    /** The widget knows what a ticket is, and is told when the one it names was closed. */
    tickets?: boolean;
  },
): Promise<FoundConversation> {
  const { config, supabase, req, workspaceId, signedVisitorId, ownSessionId } = visitor;
  let convId = body.conversation_id || null;
  let visitorScopeRead: Promise<VisitorConversationScope | null> | null = null;
  const visitorScope = () => (visitorScopeRead ??= signedVisitorId
    ? resolveVisitorConversationScope(supabase, workspaceId, signedVisitorId)
    : Promise.resolve(null));
  // The message joined the visitor's live conversation instead of the one
  // the widget asked for (a new thread, an ended or foreign one, a
  // resolved one with a newer live one beside it): the widget loads it.
  let continued = false;
  // The conversation named cannot take this message: not this visitor's,
  // or closed.
  let namedUnusable = false;
  // The conversation named, when it already has its contact.
  let withContact: string | null = null;
  // The visitor's own conversation the widget named, closed: the one a
  // message racing the inactivity close goes back to
  // (liveConversationForNextMessage, migration 284).
  let namedClosed: { id: string; status: string; metadata: unknown } | null = null;

  // Verify conversation ownership if provided: by the signed visitor alone
  // (verifyConversationOwnership reads it from the request).
  if (convId) {
    const ownership = await verifyConversationOwnership(config, convId, workspaceId, null, null, req);
    // A read that failed starts no second thread: the widget sends the message again.
    if (ownership.failed) return { failed: true };
    if (!ownership.valid) {
      convId = null; // Will create new conversation
      namedUnusable = true;
    } else {
      const conv = ownership.conversation;
      if (conv.contact_id) withContact = conv.id;
      // Threads created before the session link existed carry no
      // visitor_session_id. Fill it (never overwrite) from this visitor's
      // own cookie session so the operator's presence panel can find them.
      if (!conv.visitor_session_id && conv.status !== 'closed') {
        const linkSessionId = await resolveCookieVisitorSessionId(supabase, req, workspaceId);
        if (linkSessionId) {
          await supabase.from('conversations')
            .update({ visitor_session_id: linkSessionId })
            .eq('id', convId).is('visitor_session_id', null);
        }
      }
      // Shared lifecycle: `closed` is archived and must never be revived —
      // the message below starts a brand new conversation instead (the
      // one exception: it raced the inactivity close, see
      // liveConversationForNextMessage below).
      // `pending`/`resolved` stay untouched here: those transitions are
      // customer-reply transitions applied AFTER the message is committed
      // (applyInboundConversationLifecycle), so they emit a timeline event
      // and a realtime update instead of changing status silently.
      if (conv.status === 'closed') {
        namedClosed = { id: convId, status: conv.status, metadata: conv.metadata };
        convId = null;
        namedUnusable = true;
      } else if (conv.status === 'resolved') {
        // Resolved is live for the visitor: the message reopens it. Unless
        // a newer open or pending conversation of theirs exists (a stale
        // tab, an operator's late reply that reopened another): that one
        // is the current one, and the message goes there.
        const newer = await findLiveVisitorConversation(supabase, workspaceId, await visitorScope(), {
          excludeId: convId, statuses: ['open', 'pending'],
        });
        if (newer && Date.parse(String(newer.updatedAt || '')) > Date.parse(String(conv.updated_at || ''))) {
          convId = newer.id;
          continued = true;
        }
      }
    }
  }

  // A new thread (force_new_conversation, "+ New conversation" or the first
  // message of a fresh one), or the named conversation cannot take it:
  // while the visitor has a live conversation the message goes there (and
  // nothing is created, so no quota is spent); else, when the one it named
  // was closed by the inactivity close within the grace (the message raced
  // the close), that one, put back as it was (the same thread: not
  // `continued`); else a new one is created, never an older one by
  // identity (forceNew below).
  const wantsNext = body.force_new_conversation === true || namedUnusable;
  if (!convId && wantsNext) {
    const live = await liveConversationForNextMessage(config, supabase, workspaceId, await visitorScope(), { closed: namedClosed });
    if (live?.reopened) {
      convId = live.id;
    } else if (live) {
      convId = live.id;
      continued = true;
    }
    // A closed ticket is final, and what was written for it goes nowhere else
    // unseen: the visitor is told, and follows it up. (Not one that is back,
    // nor a message that was in it before the close, whose answer was lost.)
    if (namedClosed && !live?.reopened && body.tickets && !body.force_new_conversation
      && await ticketsAreOn(config, workspaceId) && await isTicket(supabase, namedClosed.id)) {
      if (!(await holdsMessage(supabase, namedClosed.id, body.client_message_id))) {
        return { convId: null, continued: false, wantsNext, withContact, closedTicket: namedClosed.id };
      }
      convId = namedClosed.id;
      continued = false;
    }
  }

  // Try to find existing conversation by visitor identity
  if (!convId && !wantsNext && signedVisitorId) {
    // By session (the visitor's own)
    if (ownSessionId) {
      const { data: existingConv } = await supabase
        .from('conversations').select('id')
        .eq('workspace_id', workspaceId).eq('visitor_session_id', ownSessionId)
        .in('status', INBOUND_REUSABLE_STATUSES as unknown as string[])
        .order('updated_at', { ascending: false }).limit(1).maybeSingle();
      if (existingConv) convId = existingConv.id;
    }

    // By the visitor's contact (services/widget/visitorContact.ts)
    if (!convId) {
      const contact = await findVisitorContact<{ id: string }>(supabase, workspaceId, signedVisitorId);

      if (contact) {
        // Prefer an existing open/pending thread for this contact so
        // returning visitors land in the same conversation instead of
        // spawning a new one each visit.
        // open / pending / resolved are continuable; `closed` is archived
        // and deliberately excluded so it spawns a new conversation. So is
        // another channel's conversation of the same contact.
        const { data: existingConv } = await supabase
          .from('conversations').select('id')
          .eq('workspace_id', workspaceId).eq('contact_id', contact.id)
          // Never the contact's thread on another channel.
          .or(WIDGET_CHANNEL_FILTER)
          .in('status', INBOUND_REUSABLE_STATUSES as unknown as string[])
          .order('updated_at', { ascending: false }).limit(1).maybeSingle();
        if (existingConv) {
          // No silent status change: pending/resolved transition after the
          // message is committed, with timeline event + realtime echo.
          convId = existingConv.id;
        }
      }
    }

    // SECURITY: there is deliberately NO fallback that resolves a contact by
    // the visitor-supplied `visitor_email` / `visitor_phone` and appends to
    // that contact's open thread. Those fields are unverified claims — the
    // old fallback let anyone who typed a customer's email post into (and
    // receive the conversation_id of) that customer's conversation.
    // Cross-device continuation goes through /identity/verify/confirm or
    // the continuity cookie instead.
  }
  return { convId, continued, wantsNext, withContact };
}

export interface NewConversation {
  /** What the visitor said of themselves: unverified, for a contact of their own only. */
  details?: { visitor_name?: string | null; visitor_email?: string | null; visitor_phone?: string | null };
  /** `visitor_id` and `session_id` of the body, for a page that keeps no cookie. */
  body?: { visitor_id?: string | null; session_id?: string | null };
  /** What a retry of the same request finds its conversation by. */
  threadKey: string | null;
  clientMessageId?: string | null;
  subject: string | null;
  /** Match nobody by who they are (findOpenConversation `wantsNext`). */
  forceNew: boolean;
  /** For a conversation that is made now, never one that is there. */
  metadata?: Record<string, unknown>;
}

/** The visitor's contact: their own, or a placeholder made for them. */
export const contactForConversation = (visitor: ConversationVisitor, details: NewConversation['details'] = {}): Promise<string | null> =>
  inContactTurn(visitor.workspaceId, visitor.signedVisitorId, () => ensureVisitorContact(visitor.supabase, {
    workspaceId: visitor.workspaceId,
    visitorId: visitor.signedVisitorId,
    sessionId: visitor.ownSessionId,
    name: details.visitor_name || null,
    email: details.visitor_email || null,
    phone: details.visitor_phone || null,
  }));

/** Opens the conversation, or gives back the one a request with the same key made. Throws when it cannot. */
export async function createOpenConversation(
  visitor: ConversationVisitor, res: Response, contactId: string | null, input: NewConversation,
): Promise<{ convId: string; created: boolean }> {
  const { config, supabase, req, workspaceId, signedVisitorId, ownSessionId } = visitor;
  const body = { ...input.details, ...input.body };
  const clientMessageId = input.clientMessageId ?? null;
  // Cross-widget continuity: pin the contact on this device's visitor
  // sessions and refresh the continuity cookie so the CALL widget skips
  // its pre-call form for the same person.
  if (contactId) {
    try {
      // The signed visitor's sessions only, as for the contact above.
      if (signedVisitorId) {
        await pinContactOnVisitorSessions(supabase, workspaceId, signedVisitorId, contactId);
      }
      await issueContinuityCookieForContact(
        supabase, req, res, workspaceId, contactId, 'chat_widget',
      );
    } catch (e) {
      console.warn('[widget] cross-widget identity link failed:', e?.message || e);
    }
  }

  // Atomic match-or-create (migration 071), under one advisory lock per
  // signed visitor (lockKey below). Two genuinely different messages
  // sent at the same instant by the same visitor converge on ONE
  // conversation when the second may match the first by contact: the
  // loser blocks on the lock and then matches the winner's row. A new
  // thread's first message matches nobody by identity (forceNew), so two
  // of those at the very same instant (two fresh tabs with nothing live,
  // the guard above having run outside the lock) can still make two: a
  // live-only contact match inside the RPC would close that, a change
  // of SQL for a later migration of its own (not 284). `closed` threads
  // are never matched, so the archived one stays archived.
  //
  // Lost-response retry safety: the widget client sends NEITHER
  // visitor_id NOR session_id on POST /message (identity there is the
  // signed visitor, from the HttpOnly `dvsid` cookie or the credential
  // header), and a new thread's first message matches nobody by
  // identity, so p_match_session_id/p_match_contact_id below never find
  // the thread a retry of it should land in. Concretely: visitor sends
  // message 1, the server creates conversation A and inserts message A, but the
  // HTTP response is lost before the client sees `conversation_id`. The
  // client still believes it has no conversation. A retry (manual or
  // via resendMessage(), reusing the SAME client_message_id) would,
  // without this, call ensure_active_conversation a second time with no
  // match key that could find conversation A — creating a second
  // conversation B with a duplicate logical message. That is a real
  // conversation-level duplicate no `client_message_id` check inside a
  // single conversation can catch, since it never learns conversation A
  // exists.
  //
  // Fix: reuse the RPC's existing `p_match_thread_key` mechanism (today
  // only exercised by channel bridges — Telegram/WhatsApp/etc. thread
  // ids) as a client-message-scoped creation-idempotency key. It is
  // matched — inside the SAME advisory-locked transaction as the
  // insert — BEFORE the session/contact fallback, so a retry with the
  // identical client_message_id deterministically finds conversation A
  // instead of creating conversation B, and namespaced
  // (`widget_cmid:`) so it can never collide with a real external
  // channel thread key.
  //
  // This does NOT weaken "+ New conversation": forcingNew() always
  // mints a brand-new client_message_id for that first message (see
  // runtime.js sendMessage), so the thread-key match only ever reunites
  // RETRIES of the exact same compose attempt — it never reattaches to
  // an unrelated prior open conversation the way matching on a stable
  // visitor/session identity would.
  const widgetThreadKey = input.threadKey;
  // "+ New conversation" (force_new_conversation): the visitor asked for
  // a NEW thread, so nothing may match by who they are. The contact
  // (and session) match below would hand back their latest open thread
  // — the very one they chose to leave — and the "new" message would
  // land in it. Only the client-message key stays: it reunites retries
  // of this same first message with the thread it created.
  // After a close or an unusable id the same holds: live (found above) or
  // new, never an older thread of theirs.
  const forceNew = input.forceNew;
  // One lock per signed visitor, so two first messages of theirs
  // (two tabs) serialize inside the RPC; a retry also matches its own
  // thread key first. Without a signed visitor, as before.
  const lockKey = (signedVisitorId ? `visitor:${signedVisitorId}` : null)
    || clientMessageId || body.session_id || body.visitor_id || contactId || `anon:${Date.now()}:${Math.random()}`;
  // The link (not a match key): which session this conversation belongs
  // to, so presence-by-conversation and the Visitors list can pair them.
  // Taken from the signed cookie because the widget sends no session_id.
  // It stays out of p_match_session_id on purpose — see above: a new
  // compose must never reattach to an older open thread by identity.
  const linkSessionId = ownSessionId || await resolveCookieVisitorSessionId(supabase, req, workspaceId);
  // Without a session and a contact nothing says whose it is: while there are
  // tickets it names its visitor, by which a ticket they send at the same
  // moment finds it (visitor_ticket_create, migration 464).
  const namesVisitor = !!signedVisitorId && !linkSessionId && !contactId && await ticketsAreOn(config, workspaceId);
  const { data: ensured, error: convErr } = await supabase.rpc('ensure_active_conversation', {
    p_workspace_id: workspaceId,
    p_lock_key: lockKey,
    p_match_thread_key: widgetThreadKey,
    p_match_session_id: forceNew ? null : ownSessionId,
    p_match_contact_id: forceNew ? null : contactId,
    p_contact_id: contactId,
    p_visitor_session_id: linkSessionId,
    p_subject: input.subject,
    // Applied on INSERT only (072): a matched or retried thread is never
    // changed. A greeted one is the AI's from its first moment (never
    // managed_by_ai: its first turn stays the visitor's question's).
    p_metadata: {
      ...(widgetThreadKey ? { channel_thread_key: widgetThreadKey } : {}),
      ...(namesVisitor ? { visitor_id: signedVisitorId } : {}),
      ...input.metadata,
    },
  });

  if (convErr) throw convErr;
  const ensuredRow = Array.isArray(ensured) ? ensured[0] : ensured;
  if (!ensuredRow?.id) throw new Error('conversation creation failed');
  const convId = ensuredRow.id as string;
  const createdNewConversation = Boolean(ensuredRow.created);

  // Only the winner emits creation events — the losing concurrent request
  // attached to an existing conversation and must not duplicate them.
  if (createdNewConversation) {
    // Phase 4b — record canonical 'created' timeline event.
    // Payload contract: { source: 'widget' }
    void recordConversationEvent(config, {
      workspaceId,
      conversationId: convId,
      eventType: 'created',
      actorType: 'visitor',
      actorId: null,
      payload: { source: 'widget' },
    });
    // If the visitor was already identified at conversation creation
    // (pre-chat, continuity restored, or details with this message),
    // surface that as 'identified' so the timeline reflects how the
    // contact attached. A placeholder contact says nobody's name: its
    // visitor is identified once they give their details.
    if (contactId) {
      const given = !!(body.visitor_name || body.visitor_email || body.visitor_phone);
      void (async () => {
        if (!given && !(await contactSaysWho(supabase, workspaceId, contactId))) return;
        // Back again only with a conversation before this one: the form
        // the visitor just filled made their contact ahead of it.
        const { data: earlier } = await supabase
          .from('conversations')
          .select('id')
          .eq('workspace_id', workspaceId)
          .eq('contact_id', contactId)
          .neq('id', convId)
          .limit(1);
        await recordConversationEvent(config, {
          workspaceId,
          conversationId: convId,
          eventType: 'identified',
          actorType: 'visitor',
          actorId: null,
          payload: {
            contact_id: contactId,
            method: body.visitor_email ? 'email' : (body.visitor_phone ? 'phone' : 'visitor_id'),
            is_new_contact: !earlier?.length,
          },
        });
      })().catch((err) => console.warn('[widget-message] identified event skipped:', err?.message || err));
    }
  }
  return { convId, created: createdNewConversation };
}

/** The signed visitor's own contact, on their conversation that has none. Best effort. */
export async function linkVisitorContact(
  supabase: ServiceClient,
  workspaceId: string,
  visitorId: string,
  conversationId: string,
): Promise<void> {
  try {
    const own = await findVisitorContact(supabase, workspaceId, visitorId);
    if (!own) return;
    const { error } = await supabase
      .from('conversations')
      .update({ contact_id: own.id })
      .eq('workspace_id', workspaceId)
      .eq('id', conversationId)
      .is('contact_id', null);
    if (error) throw new Error(error.message);
  } catch (err) {
    console.warn('[widget] contact link failed:', err instanceof Error ? err.message : err);
  }
}
