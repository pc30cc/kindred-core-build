/**
 * AI Agent engine — public types.
 *
 * Mechanically extracted from server/services/ai-agent/engine.ts (Phase 5
 * engine extraction). No behavior change; text unchanged.
 */
import type { RetrievedSource } from '../retrieval.js';

export interface MaybeRunInput {
  workspaceId: string;
  conversationId: string;
  visitorMessageId: string;
  question: string;
  /** The language to answer in, when the caller has decided it (a bot's menu language). */
  locale?: string;
  /** The language the visitor's widget shows: followed when the message does not say its own. */
  shownLocale?: string | null;
  /**
   * That language as the widget reported it, a pack language included
   * (`shownLocale` knows the region's only). A hint, read only while the AI
   * answers in more than those (docs/visitor-widget/P2E.md §3).
   */
  uiLanguage?: string | null;
  /**
   * The visitor tapped the bot's /start and `question` is the greeting line
   * that stands for it: they asked nothing, so the question before it keeps
   * its own turn, and whatever they send next takes the greeting's place.
   */
  menuTap?: boolean;
  /** E2C — sanitized visitor page context from the widget. */
  pageContext?: {
    currentPageUrl?: string | null;
    currentPageOrigin?: string | null;
    currentPagePath?: string | null;
    currentPageTitle?: string | null;
    referrer?: string | null;
    source?: string;
    /** The product the page says it is of: a hint, read again from the store connected to that page (P4.md §6.3). */
    productId?: string | null;
  } | null;
  /**
   * AI Proactive Nudge continuity — set only when this visitor message
   * originated from the visitor clicking an AI-generated launcher nudge's
   * CTA. The topic/message here are re-read server-side from
   * widget_ai_nudges by nudge_id (never trusted verbatim from the client)
   * so the AI Agent continues the same subject instead of a generic
   * greeting. See server/routes/widget.ts's nudge_context handling.
   */
  nudgeContext?: { topic: string; message: string } | null;
  /**
   * Human Guidance UX — the turn was explicitly requested by an authenticated
   * operator pressing "AI Reply Now" instead of by an inbound visitor message.
   * The pipeline is IDENTICAL (same context, retrieval, grounding, freshness,
   * delivery, accounting); this flag only relaxes the throttles/modes that
   * exist to stop the AI from speaking *unasked*.
   */
  operatorReplyNow?: boolean;
  /**
   * The operator's request this forced turn answers (the reply-now
   * idempotencyKey). Each request is one billable operation; without it every
   * forced turn counts as a new one.
   */
  operatorRequestId?: string | null;
  /** Operator who requested the forced turn (telemetry only). */
  operatorId?: string | null;
  /**
   * AI billing — the Run opened by the engine for this business operation.
   * Every billable AI component of the turn (retrieval embeddings, main
   * completion, retries, fallbacks) is recorded under this single Run.
   */
  runCtx?: import('../../ai-billing/runContext.js').AiRunContext | null;
}


export interface MaybeRunResult {
  ran: boolean;
  action: 'replied' | 'suggested' | 'handoff' | 'no_answer' | 'skipped' | 'failed';
  reason?: string;
  suggestionId?: string | null;
  runId?: string | null;
  messageId?: string | null;
  /**
   * True when the visitor-facing artifact persisted but the run row could NOT
   * be promoted to its final accounting state (status/credits). The caller
   * must treat the run as pending reconciliation, not as billed.
   */
  finalizationPending?: boolean;
}

export type { RetrievedSource };
