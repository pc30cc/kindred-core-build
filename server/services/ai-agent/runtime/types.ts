/**
 * AI Agent — C2 runtime evaluator shared types.
 */
import type { AgentSettings } from '../settings.js';
import type { AiAgentRuntimeConfig } from '../runtimeConfig.js';
import type { ConversationState } from '../conversationState.js';
import type { DetectedTopic } from '../topics/types.js';
import type { ContentTexts } from '../../contentTranslation/resolve.js';

/** What the evaluators read of a detected topic. */
export type RuntimeTopic = Pick<DetectedTopic, 'slug' | 'name'>;

export interface RuntimeEvaluationContext {
  workspaceId: string;
  conversationId: string | null;
  visitorMessageId?: string | null;
  visitorText: string;
  /** The visitor asked for a person, in a language `visitorText` need not show (humanRequest.ts). Unset: read from the text alone. */
  askedForPerson?: boolean;
  inputLanguage: string;
  responseLanguage: string;
  /** The visitor's language was read from what they wrote, in any language (P2E). Unset: every text in Persian's script counts as Persian. */
  languageRead?: boolean;
  /** The published translations of the automations' texts in `responseLanguage` (automationTexts.ts). Unset: there are only the owner's words. */
  texts?: ContentTexts;
  topTopic?: RuntimeTopic | null;
  detectedTopics: RuntimeTopic[];
  settings: AgentSettings;
  runtimeConfig: AiAgentRuntimeConfig | null;
  conversationState: ConversationState | null;
  currentPageUrl?: string | null;
  /** The visitor's contact, for the conditions on it. Null: not read, or not readable. */
  prechat?: { email?: string | null } | null;
  answerStrategy?: { action?: string; confidence?: number; reason?: string | null } | null;
  /**
   * Precise reason behind the widget's online/offline availability state
   * (see server/services/widget/availability.ts's AvailabilityReason), NOT
   * the reduced online/offline boolean. Only 'outside_hours'/'override_closed'
   * mean "outside the configured business-hours schedule" — 'no_operators_online'
   * and 'always_offline'/'disabled' are distinct availability states that must
   * not be conflated with a business-hours match (Follow-up 9C).
   */
  availabilityReason?: string | null;
  now: number;
}

export type RuntimeActionType =
  | 'reply_template'
  | 'handoff'
  | 'keep_ai'
  | 'mark_priority'
  | 'assign_team_planned'
  | 'assign_operator_planned'
  | 'create_ticket_planned'
  | 'internal_note_planned'
  | 'tag_planned'
  | 'workflow_planned'
  | 'tool_planned'
  | 'tool_executed'
  | 'skip';

export type RuntimeActionSource =
  | 'routing_rule'
  | 'message_trigger'
  | 'workflow'
  | 'internal_tool'
  | 'runtime_policy';

export interface RuntimeAction {
  type: RuntimeActionType;
  reason?: string;
  source: RuntimeActionSource;
  sourceId?: string | null;
  sourceName?: string | null;
  payload?: Record<string, unknown>;
  executed: boolean;
  skippedReason?: string;
}