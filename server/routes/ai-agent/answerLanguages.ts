/**
 * AI Agent router — the languages the workspace's AI answers visitors in
 * (plan key `ai_multilingual_answers`, migration 461e;
 * docs/visitor-widget/P2E.md §9). The rule is shared/aiAnswerLanguages.ts.
 *
 *   GET /answer-languages?workspaceId=   any member: what the AI section's
 *                                        Behavior page shows (AnswerLanguagesView;
 *                                        without the plan key no language is named)
 *   PUT /answer-languages                {workspaceId, enabled, languages: id[] | null}
 *                                        the owner or an admin; null = every
 *                                        published language, left out = as it is
 *
 * Both behind requireModule('ai_assistant'). The PUT answers:
 *   400 invalid_params | answer_language_not_published (+ language)
 *   403 owner_or_admin_required | feature_not_available (never for turning it off)
 *   409 ai_languages_migration_required   before 461e
 *   503 answer_languages_unavailable      the plan, the published list or the
 *                                         settings cannot be read: nothing is saved
 *
 * The switch and the list are kept when the plan loses the key or a language
 * is no longer published; the turn ignores them then. These are the only
 * reader and writer of the two columns: GET /settings does not show them and
 * PUT /settings refuses them.
 */
import express, { type Request, type Response, type Router } from 'express';
import { z } from 'zod';
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { checkEntitlementFromDB, requireModule } from '../../middleware/featureGating.js';
import { boundedArray } from '../../lib/boundedZod.js';
import { publishCacheInvalidation } from '../../lib/cacheBus.js';
import { redactSecrets } from '../../lib/redactSecrets.js';
import { serverConfigOf } from '../../lib/workspaceAuth.js';
import { insertAuditLogRows } from '../../services/auditLog.js';
import { isUnreadableEntitlementReason } from '../../services/billing/entitlementParse.js';
import { getPlatformAllowedLocales } from '../../services/platformRegion.js';
import { publishedVisitorLanguagesNow } from '../../services/ai-agent/answerLanguages.js';
import { pinnedAnswerLocale, visitorAllowList } from '../../services/ai-agent/replyLanguage.js';
import { getOrCreateSettings, type AgentSettings } from '../../services/ai-agent/settings.js';
import { visitorLanguageRows } from '../../services/widget/visitorLanguages.js';
import {
  AI_MULTILINGUAL_ANSWERS_KEY,
  aiAnswerLanguages,
  aiMultilingualPlanAllows,
  parseAnswerLanguages,
  type AnswerLanguagesView,
} from '../../../shared/aiAnswerLanguages.js';
import { VISITOR_LANGUAGE_IDS } from '../../../shared/visitorLanguages.js';
import { authorizeMember, isOwnerOrAdmin, requireWorkspace } from './shared.js';

export const answerLanguagesRouter: Router = express.Router();

type Stored = Pick<AgentSettings, 'multilingual_answers' | 'answer_languages'>;

/** Everything the card and a save are decided by, read fresh. Throws when any of it cannot be read. */
interface Known {
  planAllows: boolean;
  settings: AgentSettings;
  published: string[];
  today: string[];
  pinned: string | null;
}

/** Unlike a turn's reader (services/ai-agent/answerLanguages.ts), a plan that cannot be read is an outage here, not a no. */
async function planAllows(config: ServerConfig, workspaceId: string): Promise<boolean> {
  const plan = await checkEntitlementFromDB(
    config.supabaseUrl, config.supabaseServiceRoleKey, workspaceId, AI_MULTILINGUAL_ANSWERS_KEY,
    { selfHostBillingUnlimited: config.selfHostBillingUnlimited === true },
  );
  if (isUnreadableEntitlementReason(plan.reason) || plan.plan === 'error') throw new Error(`plan unreadable (${plan.reason})`);
  return aiMultilingualPlanAllows(plan.allowed === true);
}

async function readKnown(config: ServerConfig, workspaceId: string): Promise<Known> {
  const [allows, settings, published, platform] = await Promise.all([
    planAllows(config, workspaceId),
    getOrCreateSettings(config, workspaceId),
    publishedVisitorLanguagesNow(config),
    getPlatformAllowedLocales(config),
  ]);
  const today = visitorAllowList(settings.allowed_locales, platform);
  // As the answers follow it (messageLanguage.ts): one of what the AI answers in, or the workspace's own.
  const answers = aiAnswerLanguages({ planValue: allows, switchOn: settings.multilingual_answers === true, chosen: storedLanguages(settings), published, today });
  return { planAllows: allows, settings, published, today, pinned: await pinnedAnswerLocale(config, workspaceId, settings, answers) };
}

/** Migration 461e: before it the row has no such column. */
const isReady = (settings: Stored): boolean => settings.multilingual_answers !== undefined;

const storedLanguages = (settings: Stored): string[] | null => (Array.isArray(settings.answer_languages) ? settings.answer_languages : null);

function viewOf(known: Known, stored: Stored): AnswerLanguagesView {
  const { published, today, planAllows: available } = known;
  const base = {
    ready: isReady(stored),
    available,
    offered: published.some((id) => !today.includes(id)),
    enabled: stored.multilingual_answers === true,
    always: today,
    pinned: known.pinned,
  };
  if (!available) return { ...base, chosen: null, published: [], effective: [] };
  const chosen = storedLanguages(stored);
  return {
    ...base,
    chosen,
    published: visitorLanguageRows(published),
    effective: [...aiAnswerLanguages({ planValue: true, switchOn: base.enabled, chosen, published, today })],
  };
}

function unavailable(res: Response, err: unknown) {
  if (res.headersSent) return undefined;
  console.error('[ai-answer-languages]', redactSecrets(err instanceof Error ? err.message : String(err)));
  return res.status(503).json({ error: 'answer_languages_unavailable', retryable: true });
}

const migrationRequired = (res: Response) => res.status(409).json({ error: 'ai_languages_migration_required' });

const isColumnMissing = (error: { code?: string } | null): boolean => ['42703', 'PGRST204'].includes(String(error?.code ?? ''));

// ─── GET /answer-languages ───
answerLanguagesRouter.get('/answer-languages', requireModule('ai_assistant'), async (req: Request, res: Response) => {
  const config = serverConfigOf(req);
  const workspaceId = requireWorkspace(req);
  if (!workspaceId) return res.status(400).json({ error: 'Missing workspaceId' });
  const auth = await authorizeMember(req, res, config, workspaceId);
  if (!auth) return undefined;
  try {
    const known = await readKnown(config, workspaceId);
    return res.json(viewOf(known, known.settings));
  } catch (err) {
    return unavailable(res, err);
  }
});

// ─── PUT /answer-languages ───
const putSchema = z.object({
  workspaceId: z.string().uuid(),
  enabled: z.boolean(),
  languages: boundedArray(z.string().max(35), VISITOR_LANGUAGE_IDS.length).nullable().optional(),
}).strict();

answerLanguagesRouter.put('/answer-languages', requireModule('ai_assistant'), async (req: Request, res: Response) => {
  const config = serverConfigOf(req);
  const parsed = putSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'invalid_params', details: parsed.error.flatten().fieldErrors });
  }
  const { workspaceId, enabled } = parsed.data;
  const asked = parsed.data.languages === undefined ? null : parseAnswerLanguages(parsed.data.languages);
  if (asked?.ok === false) return res.status(400).json({ error: 'invalid_params', details: { languages: ['unknown or repeated language'] } });
  const auth = await authorizeMember(req, res, config, workspaceId);
  if (!auth) return undefined;
  if (!isOwnerOrAdmin(auth.role, auth.isAdmin)) return res.status(403).json({ error: 'owner_or_admin_required' });
  try {
    const known = await readKnown(config, workspaceId);
    if (!isReady(known.settings)) return migrationRequired(res);
    if (enabled && !known.planAllows) {
      return res.status(403).json({ error: 'feature_not_available', feature: AI_MULTILINGUAL_ANSWERS_KEY, upgrade_required: true });
    }
    const before = { enabled: known.settings.multilingual_answers === true, languages: storedLanguages(known.settings) };
    const after = { enabled, languages: asked ? asked.languages : before.languages };
    // What the row holds already never blocks another save.
    const refused = after.languages?.find((id) => !known.published.includes(id) && !known.today.includes(id) && !before.languages?.includes(id));
    if (refused) return res.status(400).json({ error: 'answer_language_not_published', language: refused });

    const stored: Stored = { multilingual_answers: after.enabled, answer_languages: after.languages };
    if (JSON.stringify(before) !== JSON.stringify(after)) {
      const sb = getServiceClient(config);
      const { error } = await sb.from('ai_agent_settings').update(stored).eq('workspace_id', workspaceId).select('workspace_id').single();
      if (error) {
        if (isColumnMissing(error)) return migrationRequired(res);
        throw new Error(`ai_agent_settings write failed: ${error.message}`);
      }
      const { error: auditError } = await insertAuditLogRows(config, sb, {
        workspace_id: workspaceId,
        user_id: auth.userId,
        action: 'ai_answer_languages_updated',
        entity_type: 'ai_agent_settings',
        entity_id: workspaceId,
        old_value: before,
        new_value: after,
      });
      if (auditError) console.warn('[ai-agent] the answer languages were saved but not audited:', auditError.message);
      publishCacheInvalidation([`widget:${workspaceId}`]);
    }
    return res.json(viewOf(known, stored));
  } catch (err) {
    return unavailable(res, err);
  }
});
