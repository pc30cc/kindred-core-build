/**
 * SUPER ADMIN → WIDGET SETTINGS → VISITOR LANGUAGES.
 *
 * Mounted under adminRouter, which already gates `/api/admin/*` behind
 * `requirePlatformAdmin`; each handler asks again for the actor's id, as the
 * other admin routers do.
 *
 * Which languages visitors may read the chat and the call widget in, in what
 * order, and which one they get when nothing else decides, for the running
 * edition (widget_edition_settings.visitor_languages, migration 449;
 * shared/visitorLanguages.ts, docs/visitor-widget/P2A.md). An empty list is
 * "not set up": widgets speak the region's languages, as before. The
 * dashboard and the help center never read this list; the AI's answers do
 * where a workspace turned that on, and a visitor's e-mail does behind the
 * switch below (docs/visitor-widget/P2E.md).
 *
 * Beside it, the languages in preview (docs/visitor-widget/P2C.md §6): only
 * this page reads them, and nothing a visitor or a workspace gets says they
 * exist. A language is published only when this build has its files and its
 * words passed the automatic checks (`checks`).
 *
 * PUT /mail is that switch, saved apart from the list: the reply e-mail in the
 * visitor's language (visitor_mail_languages, migration 449e; before it 409).
 *
 * A save is audited (admin.visitor_languages.changed) and publishes
 * `platform`, so every backend process gives the new list on the next page
 * view. The edition comes from getPlatformEdition, which answers 503 rather
 * than show or write a guessed edition's row; before migration 449 a save
 * answers 409.
 */
import { Router } from 'express';
import type { Request } from 'express';
import { z } from 'zod';
import { boundedArray } from '../lib/boundedZod.js';
import type { ServerConfig } from '../config.js';
import { getServiceClient } from '../supabase.js';
import { requirePlatformAdmin } from '../lib/workspaceAuth.js';
import { publishCacheInvalidation } from '../lib/cacheBus.js';
import { insertAuditLogRows } from '../services/auditLog.js';
import { getPlatformAllowedLocales, getPlatformEdition } from '../services/platformRegion.js';
import { respondEditionUnavailable } from '../services/editionSettings.js';
import {
  isVisitorLanguageShipped,
  visitorLanguageChecks,
  isVisitorLanguagesColumnMissing,
  isVisitorMailColumnMissing,
  readEditionVisitorLanguages,
  readVisitorMailSwitch,
  saveEditionVisitorLanguages,
  saveVisitorMailSwitch,
  visitorPackReview,
  VISITOR_LANGUAGES_MIGRATION_REQUIRED,
  VISITOR_MAIL_MIGRATION_REQUIRED,
  type EditionVisitorLanguagesRow,
} from '../services/widget/visitorLanguages.js';
import type { Edition } from '../../shared/edition.js';
import {
  isPackLanguage,
  parseVisitorLanguagePolicy,
  readVisitorLanguagePolicy,
  visitorLanguageState,
  VISITOR_LANGUAGES,
} from '../../shared/visitorLanguages.js';
import { mayPublish } from '../../shared/visitorLanguageReview.js';

export const adminVisitorLanguagesRouter = Router();

function serverConfigOf(req: Request): ServerConfig {
  return (req as unknown as Request & { serverConfig: ServerConfig }).serverConfig;
}

const visitorLanguagesSchema = z.object({
  enabled: boundedArray(z.string().trim().min(1).max(16), 60),
  // Left out (a page opened before there was one): the stored one stays.
  preview: boundedArray(z.string().trim().min(1).max(16), 60).optional(),
  fallback: z.string().trim().max(16).nullable(),
}).strict();

const visitorMailSchema = z.object({ enabled: z.boolean() }).strict();

/** Problems told per language: the page names a few, and a broken pack has hundreds. */
const PROBLEMS_TOLD = 20;
function checksOf(id: string) {
  const checks = visitorLanguageChecks(id);
  return checks && { ...checks, words: { ...checks.words, problems: checks.words.problems.slice(0, PROBLEMS_TOLD) } };
}

async function languagesBody(config: ServerConfig, edition: Edition, row: EditionVisitorLanguagesRow) {
  return {
    edition,
    ready: row.ready,
    enabled: row.policy.enabled,
    preview: row.policy.preview ?? [],
    fallback: row.policy.fallback,
    languages: VISITOR_LANGUAGES.map((language) => ({
      id: language.id,
      name: language.name,
      english: language.english,
      dir: language.dir,
      builtIn: !isPackLanguage(language.id),
      // False: this build has no files for it, so it can be neither chosen nor served.
      shipped: isVisitorLanguageShipped(language.id),
      review: visitorPackReview(language.id),
      // What the automatic checks said; null: not checked.
      checks: checksOf(language.id),
    })),
    regionLanguages: await getPlatformAllowedLocales(config),
    updatedAt: row.updatedAt,
    mail: await readVisitorMailSwitch(config, edition),
  };
}

adminVisitorLanguagesRouter.get('/', async (req, res) => {
  if (!(await requirePlatformAdmin(req, res))) return;
  const config = serverConfigOf(req);
  try {
    const edition = await getPlatformEdition(config);
    return res.json(await languagesBody(config, edition, await readEditionVisitorLanguages(config, edition)));
  } catch (err) {
    if (respondEditionUnavailable(res, err)) return;
    return res.status(500).json({ error: (err as Error).message });
  }
});

adminVisitorLanguagesRouter.put('/', async (req, res) => {
  const actorId = await requirePlatformAdmin(req, res);
  if (!actorId) return;
  const parsed = visitorLanguagesSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      error: 'Invalid input',
      issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    });
  }
  const asked = { enabled: parsed.data.enabled, preview: parsed.data.preview, fallback: parsed.data.fallback };
  const refused = parseVisitorLanguagePolicy(asked);
  if (refused.ok === false) return res.status(400).json({ error: refused.code });
  const config = serverConfigOf(req);
  try {
    // Never written into a guessed edition: unknown answers 503.
    const edition = await getPlatformEdition(config);
    const previous = await readEditionVisitorLanguages(config, edition);
    if (!previous.ready) return res.status(409).json(VISITOR_LANGUAGES_MIGRATION_REQUIRED);
    const wanted = parseVisitorLanguagePolicy(asked, previous.policy);
    if (wanted.ok === false) return res.status(400).json({ error: wanted.code });
    // What is published already blocks nothing, kept or turned back to preview.
    const published = wanted.policy.enabled.filter((id) => !previous.policy.enabled.includes(id));
    const previewed = (wanted.policy.preview ?? []).filter((id) => visitorLanguageState(previous.policy, id) === 'disabled');
    const missing = [...published, ...previewed].find((id) => !isVisitorLanguageShipped(id));
    if (missing) return res.status(409).json({ error: 'visitor_language_not_shipped', id: missing });
    const failed = published.find((id) => !mayPublish(visitorLanguageChecks(id)));
    if (failed) return res.status(409).json({ error: 'visitor_language_check_failed', id: failed });

    const saved = await saveEditionVisitorLanguages(config, edition, wanted.policy, actorId);
    if (saved.error) {
      if (isVisitorLanguagesColumnMissing(saved.error)) return res.status(409).json(VISITOR_LANGUAGES_MIGRATION_REQUIRED);
      return res.status(500).json({ error: saved.error.message });
    }
    // Both widgets' snapshots hold the list: drop them on every node.
    publishCacheInvalidation(['platform']);

    const { error: auditError } = await insertAuditLogRows(config, getServiceClient(config), {
      workspace_id: null,
      user_id: actorId,
      action: 'admin.visitor_languages.changed',
      // Its own name in the trail: the row (widget_edition_settings) also holds the template catalog.
      entity_type: 'visitor_languages',
      // The row's key is the edition (text), not a uuid: it is in the values.
      entity_id: null,
      old_value: { edition, visitor_languages: previous.policy },
      new_value: { edition, visitor_languages: wanted.policy },
    });
    if (auditError) console.warn('[admin-visitor-languages] audit_logs insert failed:', auditError.message);

    const row = saved.data as { visitor_languages?: unknown; updated_at?: string | null } | null;
    return res.json(await languagesBody(config, edition, {
      ready: true,
      policy: row ? readVisitorLanguagePolicy(row.visitor_languages) : wanted.policy,
      updatedAt: row?.updated_at ?? null,
    }));
  } catch (err) {
    if (respondEditionUnavailable(res, err)) return;
    return res.status(500).json({ error: (err as Error).message });
  }
});

/** The switch "Mail visitors in their widget's language", for the running edition. */
adminVisitorLanguagesRouter.put('/mail', async (req, res) => {
  const actorId = await requirePlatformAdmin(req, res);
  if (!actorId) return;
  const parsed = visitorMailSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid input' });
  const { enabled } = parsed.data;
  const config = serverConfigOf(req);
  try {
    const edition = await getPlatformEdition(config);
    const previous = await readVisitorMailSwitch(config, edition);
    if (!previous.ready) return res.status(409).json(VISITOR_MAIL_MIGRATION_REQUIRED);
    if (previous.enabled !== enabled) {
      const { error } = await saveVisitorMailSwitch(config, edition, enabled, actorId);
      if (error) {
        if (isVisitorMailColumnMissing(error)) return res.status(409).json(VISITOR_MAIL_MIGRATION_REQUIRED);
        return res.status(500).json({ error: error.message });
      }
      const { error: auditError } = await insertAuditLogRows(config, getServiceClient(config), {
        workspace_id: null,
        user_id: actorId,
        action: 'admin.visitor_mail_languages.changed',
        entity_type: 'visitor_languages',
        entity_id: null,
        old_value: { edition, visitor_mail_languages: previous.enabled },
        new_value: { edition, visitor_mail_languages: enabled },
      });
      if (auditError) console.warn('[admin-visitor-languages] audit_logs insert failed:', auditError.message);
    }
    return res.json({ mail: { ready: true, enabled } });
  } catch (err) {
    if (respondEditionUnavailable(res, err)) return;
    return res.status(500).json({ error: (err as Error).message });
  }
});
