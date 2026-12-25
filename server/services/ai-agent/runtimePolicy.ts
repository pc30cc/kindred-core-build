/**
 * AI Agent — runtime policy.
 *
 * Pure decision layer that combines settings, conversation state and
 * operator availability into a single "what should the engine do now?"
 * verdict. No IO inside this file beyond what the engine passes in.
 */
import type { AgentSettings, AgentMode } from './settings.js';
import type { ConversationState } from './conversationState.js';
import type { AvailabilityInfo } from './availability.js';
import { holderOfState } from './conversationHold.js';
import { resolveHumanRequestSignal, type HumanRequestSignal } from './humanRequest.js';

export type RuntimeAction =
  | 'skip'
  | 'suggest'
  | 'auto_reply'
  | 'handoff';

export type RuntimeReason =
  | 'disabled_or_off'
  | 'mode_suggest_only'
  | 'operators_online'
  | 'human_already_joined'
  | 'pending_handoff'
  | 'max_replies_reached'
  | 'rate_limited'
  | 'human_request'
  // A rule, a trigger or a workflow handed the chat off (engine/runtimeDecisionStage.ts).
  | 'routing_handoff'
  | 'trigger_handoff'
  | 'workflow_handoff'
  | 'ok';

export interface RuntimeDecision {
  action: RuntimeAction;
  reason: RuntimeReason;
  mode: AgentMode;
  availability: AvailabilityInfo['state'];
  /** True when AI is allowed to call the LLM and respond to the visitor. */
  canAutoReply: boolean;
  /** True when AI may produce an operator-facing suggestion instead. */
  canSuggest: boolean;
  notes: Record<string, unknown>;
}

/**
 * Explicit human-request check (P0-6).
 *
 * Raw `text.includes(keyword)` is not a safe authorization for a
 * state-changing handoff: owner keyword lists almost always contain generic
 * nouns ("پشتیبان", "agent", "insan") that appear in ordinary questions.
 * The configured keywords are still honoured — they are routed through the
 * canonical resolver, which normalizes Persian characters/ZWNJ, respects word
 * boundaries and requires real transfer intent.
 */
export function isHumanRequest(text: string, keywords: string[]): boolean {
  return resolveHumanRequestSignal({ text, configuredKeywords: keywords || [] }).explicit;
}

export function humanRequestSignal(text: string, keywords: string[], topicHumanRequest = false): HumanRequestSignal {
  return resolveHumanRequestSignal({ text, configuredKeywords: keywords || [], topicHumanRequest });
}

export interface RuntimePolicyInput {
  settings: AgentSettings;
  state: ConversationState;
  availability: AvailabilityInfo;
  visitorText: string;
  /**
   * Human Guidance UX — an authenticated operator explicitly asked the AI to
   * answer now ("AI Reply Now"). The guards that exist to keep the AI from
   * speaking *unasked* (suggest-only mode, operators-online, reply caps,
   * hourly throttle, human-request keyword deflection) do not apply to a turn
   * a human deliberately requested. The guards that protect the VISITOR —
   * agent disabled/off and human takeover — still apply, and every downstream
   * freshness / grounding / delivery check is unchanged.
   */
  operatorForcedReply?: boolean;
}

/** Switches some settings rows carry beyond AgentSettings (each optional, read with its default). */
type RuntimeSwitches = AgentSettings & {
  stop_on_handoff?: boolean | null;
  max_auto_replies_per_conversation?: number | null;
  allow_suggestions_after_takeover?: boolean | null;
  pause_auto_reply_after_human_reply?: boolean | null;
};

export function decideRuntime(input: RuntimePolicyInput): RuntimeDecision {
  const { state, availability, visitorText } = input;
  const settings = input.settings as RuntimeSwitches;
  const forced = input.operatorForcedReply === true;
  const base = {
    mode: settings.mode,
    availability: availability.state,
    canAutoReply: false,
    canSuggest: false,
    notes: (forced ? { operator_forced_reply: true } : {}) as Record<string, unknown>,
  };

  if (!settings.enabled || settings.mode === 'off') {
    return { ...base, action: 'skip', reason: 'disabled_or_off' };
  }

  if (forced) {
    // Ownership/handoff/takeover safety is NEVER relaxed by an operator-forced
    // turn. A human owning (or already being handed) the public conversation
    // wins: the AI must not speak over them, and "AI Reply Now" must not be a
    // way to bypass a handoff that already started. Returning to AI requires
    // the canonical "return to AI / ai_managed" transition first.
    const holder = holderOfState(state);
    if (holder === 'person') return { ...base, action: 'skip', reason: 'human_already_joined' };
    if (holder === 'waiting') return { ...base, action: 'skip', reason: 'pending_handoff' };
    return { ...base, action: 'auto_reply', reason: 'ok', canAutoReply: true };
  }


  // What the AI writes in these turns only the operator sees, so neither a
  // person who has the chat nor a waiting handoff stops it.
  const suggestion = (reason: RuntimeReason): RuntimeDecision => ({ ...base, action: 'suggest', reason, canSuggest: true });
  const suggestsOnly: RuntimeReason | null =
    settings.mode === 'suggest_only' ? 'mode_suggest_only'
      : settings.mode === 'auto_reply_when_offline' && availability.state !== 'offline' ? 'operators_online'
        : null;
  /** Beside a person who has the chat: a suggestion for them, if the owner wants those. */
  const besideAPerson = (): RuntimeDecision =>
    settings.allow_suggestions_after_takeover !== false
      ? suggestion('human_already_joined')
      : { ...base, action: 'skip', reason: 'human_already_joined' };

  // Who has the chat comes first (conversationHold.ts): while a person holds
  // it, no request, cap or throttle hands it off or says anything.
  const holder = holderOfState(state, settings);
  if (holder === 'person') return suggestsOnly ? suggestion(suggestsOnly) : besideAPerson();
  if (holder === 'waiting' && suggestsOnly) return suggestion(suggestsOnly);

  // A handoff that already waits is not made (or announced) a second time.
  const alreadyWaits: RuntimeDecision = { ...base, action: 'skip', reason: 'pending_handoff' };

  // Human request keyword always wins — don't try to "outsmart" the user.
  if (
    settings.handoff_on_human_request &&
    isHumanRequest(visitorText, settings.handoff_keywords || [])
  ) {
    return holder === 'waiting' ? alreadyWaits : { ...base, action: 'handoff', reason: 'human_request' };
  }

  // Pending handoff: AI stays quiet until operator picks up & resets.
  if (settings.stop_on_handoff !== false && state.pendingHandoffRequested) return alreadyWaits;

  // Per-conversation reply cap.
  const cap = Number(
    settings.max_auto_replies_per_conversation ??
      settings.max_replies_per_conversation ?? 3,
  );
  if (cap > 0 && state.aiRepliesCountInConversation >= cap) {
    return holder === 'waiting' ? alreadyWaits : { ...base, action: 'skip', reason: 'max_replies_reached' };
  }

  if (suggestsOnly) return suggestion(suggestsOnly);

  // Per-hour throttle, over the whole workspace. It counts and holds back
  // replies to visitors; a suggestion for the operator is not one.
  if (settings.max_replies_per_hour > 0 && state.aiRepliesInLastHour >= settings.max_replies_per_hour) {
    return holder === 'waiting' ? alreadyWaits : { ...base, action: 'skip', reason: 'rate_limited' };
  }

  if (settings.mode === 'auto_reply_when_offline') {
    return { ...base, action: 'auto_reply', reason: 'ok', canAutoReply: true };
  }

  if (settings.mode === 'auto_reply_until_human_joins') {
    // Robust takeover detection — any one of these blocks AI auto-reply. A
    // conversation an operator holds is theirs even before they write (a
    // reopened thread its operator kept, whose AI state the resolve reset).
    const humanTookOver =
      state.hasHumanAgentReplied ||
      state.isAssignedToHuman ||
      state.aiState === 'human_active' ||
      settings.stop_on_handoff !== false && state.managedByAi === false && state.aiState === 'needs_human' ||
      !!state.humanTakeoverAt;
    if (humanTookOver) return besideAPerson();
    return { ...base, action: 'auto_reply', reason: 'ok', canAutoReply: true };
  }

  if (settings.mode === 'auto_reply_always') {
    // Professional default: even in auto_reply_always, pause once a human
    // replies. A conversation somebody was given is theirs with it off too.
    const pauseAfterHuman = settings.pause_auto_reply_after_human_reply !== false;
    if (state.isAssignedToHuman || (pauseAfterHuman && (state.hasHumanAgentReplied || state.aiState === 'human_active'))) {
      return besideAPerson();
    }
    return { ...base, action: 'auto_reply', reason: 'ok', canAutoReply: true };
  }

  return { ...base, action: 'skip', reason: 'disabled_or_off' };
}
