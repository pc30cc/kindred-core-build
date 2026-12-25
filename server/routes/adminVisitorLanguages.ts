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
 * dashboard, the AI, the e-mails and the help center never read this list.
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
  isVisitorLanguagesColumnMissing,
  readEditionVisitorLanguages,
  saveEditionVisitorLanguages,
  visitorPackReview,
  VISITOR_LANGUAGES_MIGRATION_REQUIRED,
  type EditionVisitorLanguagesRow,
} from '../services/widget/visitorLanguages.js';
import type { Edition } from '../../shared/edition.js';
import {
  isPackLanguage,
  parseVisitorLanguagePolicy,
  readVisitorLanguagePolicy,
  VISITOR_LANGUAGES,
} from '../../shared/visitorLanguages.js';

export const adminVisitorLanguagesRouter = Router();

function serverConfigOf(req: Request): ServerConfig {
  return (req as unknown as Request & { serverConfig: ServerConfig }).serverConfig;
}

const visitorLanguagesSchema = z.object({
  enabled: boundedArray(z.string().trim().min(1).max(16), 60),
  fallback: z.string().trim().max(16).nullable(),
}).strict();

async function languagesBody(config: ServerConfig, edition: Edition, row: EditionVisitorLanguagesRow) {
  return {
    edition,
    ready: row.ready,
    enabled: row.policy.enabled,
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
    })),
    regionLanguages: await getPlatformAllowedLocales(config),
    updatedAt: row.updatedAt,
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
  const wanted = parseVisitorLanguagePolicy({ enabled: parsed.data.enabled ?? [], fallback: parsed.data.fallback });
  if (wanted.ok === false) return res.status(400).json({ error: wanted.code });
  const config = serverConfigOf(req);
  try {
    // Never written into a guessed edition: unknown answers 503.
    const edition = await getPlatformEdition(config);
    const previous = await readEditionVisitorLanguages(config, edition);
    if (!previous.ready) return res.status(409).json(VISITOR_LANGUAGES_MIGRATION_REQUIRED);
    const missing = wanted.policy.enabled.find((id) => !previous.policy.enabled.includes(id) && !isVisitorLanguageShipped(id));
    if (missing) return res.status(409).json({ error: 'visitor_language_not_shipped', id: missing });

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
