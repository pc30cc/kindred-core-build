/**
 * SUPER ADMIN → WIDGET SETTINGS → THE BRAND'S BOOKING LINK.
 *
 * Mounted under adminRouter, which already gates `/api/admin/*` behind
 * `requirePlatformAdmin`; each handler asks again for the actor's id, as the
 * other admin routers do.
 *
 * The page the "book a time" topic opens in the platform's OWN workspace
 * while that workspace has no link of its own, for the running edition
 * (widget_edition_settings.booking_url, migration 461c;
 * shared/widgetBooking.ts, docs/visitor-widget/P2C.md §4). A customer's
 * widget never gets it. Without one the topic starts a conversation.
 *
 * A save is audited (admin.widget_booking.changed) and publishes `platform`,
 * so every backend process gives the new link on the next page view. The
 * edition comes from getPlatformEdition, which answers 503 rather than show
 * or write a guessed edition's row; before migration 461c a save answers 409.
 */
import { Router } from 'express';
import type { Request } from 'express';
import { z } from 'zod';
import type { ServerConfig } from '../config.js';
import { getServiceClient } from '../supabase.js';
import { requirePlatformAdmin } from '../lib/workspaceAuth.js';
import { publishCacheInvalidation } from '../lib/cacheBus.js';
import { insertAuditLogRows } from '../services/auditLog.js';
import { getPlatformEdition } from '../services/platformRegion.js';
import { respondEditionUnavailable } from '../services/editionSettings.js';
import {
  BOOKING_MIGRATION_REQUIRED,
  isBookingColumnMissing,
  readEditionBooking,
  saveEditionBooking,
  type EditionBookingRow,
} from '../services/widget/booking.js';
import type { Edition } from '../../shared/edition.js';
import { parseBookingUrl } from '../../shared/widgetBooking.js';

export const adminWidgetBookingRouter = Router();

function serverConfigOf(req: Request): ServerConfig {
  return (req as unknown as Request & { serverConfig: ServerConfig }).serverConfig;
}

const bookingSchema = z.object({ bookingUrl: z.string().max(2000).nullable() }).strict();

const bookingBody = (edition: Edition, row: EditionBookingRow) => ({
  edition, ready: row.ready, bookingUrl: row.bookingUrl, updatedAt: row.updatedAt,
});

adminWidgetBookingRouter.get('/', async (req, res) => {
  if (!(await requirePlatformAdmin(req, res))) return;
  const config = serverConfigOf(req);
  try {
    const edition = await getPlatformEdition(config);
    return res.json(bookingBody(edition, await readEditionBooking(config, edition)));
  } catch (err) {
    if (respondEditionUnavailable(res, err)) return;
    return res.status(500).json({ error: (err as Error).message });
  }
});

adminWidgetBookingRouter.put('/', async (req, res) => {
  const actorId = await requirePlatformAdmin(req, res);
  if (!actorId) return;
  const parsed = bookingSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      error: 'Invalid input',
      issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    });
  }
  const wanted = parseBookingUrl(parsed.data.bookingUrl);
  if (wanted.ok === false) return res.status(400).json({ error: wanted.code });
  const config = serverConfigOf(req);
  try {
    // Never written into a guessed edition: unknown answers 503.
    const edition = await getPlatformEdition(config);
    const previous = await readEditionBooking(config, edition);
    if (!previous.ready) return res.status(409).json(BOOKING_MIGRATION_REQUIRED);

    const saved = await saveEditionBooking(config, edition, wanted.url, actorId);
    if (saved.error) {
      if (isBookingColumnMissing(saved.error)) return res.status(409).json(BOOKING_MIGRATION_REQUIRED);
      return res.status(500).json({ error: saved.error.message });
    }
    // The widget's platform snapshot holds the link: drop it on every node.
    publishCacheInvalidation(['platform']);

    const { error: auditError } = await insertAuditLogRows(config, getServiceClient(config), {
      workspace_id: null,
      user_id: actorId,
      action: 'admin.widget_booking.changed',
      // Its own name in the trail: the row (widget_edition_settings) also holds the catalog and the languages.
      entity_type: 'widget_booking',
      // The row's key is the edition (text), not a uuid: it is in the values.
      entity_id: null,
      old_value: { edition, booking_url: previous.bookingUrl },
      new_value: { edition, booking_url: wanted.url },
    });
    if (auditError) console.warn('[admin-widget-booking] audit_logs insert failed:', auditError.message);

    const row = saved.data as { updated_at?: string | null } | null;
    return res.json(bookingBody(edition, { ready: true, bookingUrl: wanted.url, updatedAt: row?.updated_at ?? null }));
  } catch (err) {
    if (respondEditionUnavailable(res, err)) return;
    return res.status(500).json({ error: (err as Error).message });
  }
});
