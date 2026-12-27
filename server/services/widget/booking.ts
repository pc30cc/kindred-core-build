/**
 * The chat widget's "book a time" on the server (docs/visitor-widget/P2C.md
 * §4): each brand's booking link in the database (migration 461c,
 * widget_edition_settings.booking_url, Super Admin), which link a workspace's
 * booking topics open, and the departments a topic may name. The order of the
 * links is shared/widgetBooking.ts.
 *
 * Every read tolerates a database from before 461c: no column reads as "no
 * link", and a booking topic starts a conversation.
 */
import type { ServerConfig } from '../../config.js';
import { getServiceClient, type ServiceClient } from '../../supabase.js';
import type { Edition } from '../../../shared/edition.js';
import type { ChatTemplateOptions, ChatTemplateTopic } from '../../../shared/chatTemplateCatalog.js';
import { publicHttpsUrl } from '../../../shared/publicLink.js';
import { bookingDestination } from '../../../shared/widgetBooking.js';
import { isRelationMissing } from '../billing/entitlementParse.js';
import { isPlatformWorkspace } from '../platformHosts.js';

type DbError = { code?: string; message?: string; details?: string } | null | undefined;

/** There is no booking_url column yet, on the workspace's row or the edition's (461c is not applied). */
export function isBookingColumnMissing(error: DbError): boolean {
  return isRelationMissing(error, 'widget_edition_settings')
    || (['42703', 'PGRST204'].includes(String(error?.code || '')) && /booking_url/.test(`${error?.message || ''} ${error?.details || ''}`));
}

/** The answer a write gives while 461c is not applied. */
export const BOOKING_MIGRATION_REQUIRED = { error: 'booking_migration_required' } as const;

export interface BookingRows {
  byEdition: Partial<Record<Edition, string>>;
  /** False before 461c. */
  ready: boolean;
  /** The read failed for another reason: the snapshot is degraded and keeps its previous links. */
  error: boolean;
}

/** Every edition's link (at most two rows), for the platform snapshot. Never throws. */
export async function readBookingRows(sb: ServiceClient): Promise<BookingRows> {
  try {
    const { data, error } = await sb.from('widget_edition_settings').select('edition, booking_url');
    if (error) {
      if (isBookingColumnMissing(error)) return { byEdition: {}, ready: false, error: false };
      console.warn('[widget] booking links read failed:', error.message);
      return { byEdition: {}, ready: true, error: true };
    }
    const byEdition: Partial<Record<Edition, string>> = {};
    for (const row of (data || []) as Array<{ edition?: string | null; booking_url?: unknown }>) {
      const url = publicHttpsUrl(row.booking_url);
      if (url && (row.edition === 'iran' || row.edition === 'international')) byEdition[row.edition] = url;
    }
    return { byEdition, ready: true, error: false };
  } catch (err) {
    console.warn('[widget] booking links read failed:', err instanceof Error ? err.message : String(err));
    return { byEdition: {}, ready: true, error: true };
  }
}

export interface EditionBookingRow {
  ready: boolean;
  bookingUrl: string | null;
  updatedAt: string | null;
}

/** The edition's link, read fresh (Super Admin). A failed read other than "before 461c" throws. */
export async function readEditionBooking(config: ServerConfig, edition: Edition): Promise<EditionBookingRow> {
  const { data, error } = await getServiceClient(config)
    .from('widget_edition_settings')
    .select('booking_url, updated_at')
    .eq('edition', edition)
    .maybeSingle();
  if (error) {
    if (isBookingColumnMissing(error)) return { ready: false, bookingUrl: null, updatedAt: null };
    throw new Error(error.message);
  }
  const row = data as { booking_url?: unknown; updated_at?: string | null } | null;
  return { ready: true, bookingUrl: publicHttpsUrl(row?.booking_url), updatedAt: row?.updated_at ?? null };
}

/** Writes the edition's link (creates its row on the first save; the catalog and the languages are untouched). */
export function saveEditionBooking(config: ServerConfig, edition: Edition, bookingUrl: string | null, actorId: string) {
  return getServiceClient(config)
    .from('widget_edition_settings')
    .upsert(
      { edition, booking_url: bookingUrl, updated_at: new Date().toISOString(), updated_by: actorId },
      { onConflict: 'edition' },
    )
    .select('booking_url, updated_at')
    .single();
}

/**
 * Where this workspace's booking topics go, or null: they start a
 * conversation. `settings` has the plan applied. Whose workspace it is, is
 * asked only when the answer matters: a booking topic, no link of the
 * workspace's own and one of the brand's. A failure there is "not the
 * platform's": the brand's link never reaches a customer's widget by mistake.
 */
export async function bookingUrlFor(
  config: ServerConfig,
  input: {
    platform: { bookingUrls?: Partial<Record<Edition, string>> };
    edition: Edition | null;
    workspaceId: string;
    settings: unknown;
    topics: readonly ChatTemplateTopic[] | null | undefined;
  },
): Promise<string | null> {
  if (!input.topics?.some((topic) => topic.booking)) return null;
  const workspaceUrl = (input.settings as { booking_url?: unknown } | null)?.booking_url;
  const own = bookingDestination({ workspaceUrl });
  const brandUrl = input.edition ? input.platform.bookingUrls?.[input.edition] : undefined;
  if (own || !brandUrl) return own;
  const platformWorkspace = await isPlatformWorkspace(config, input.workspaceId).catch(() => false);
  return bookingDestination({ workspaceUrl, brandUrl, platformWorkspace });
}

/**
 * The options without the departments that are not this workspace's, or take
 * no chats (any more): a deleted department never blocks a save. Read from
 * the database, not the routing cache, which may not know a new one yet. An
 * unreadable list drops nothing: the message drops an id that is gone
 * (widget.ts widgetChatDepartmentId).
 */
export async function withKnownTopicDepartments(sb: ServiceClient, workspaceId: string, options: ChatTemplateOptions): Promise<ChatTemplateOptions> {
  if (!options.topics?.some((topic) => topic.departmentId)) return options;
  const { data, error } = await sb
    .from('workspace_departments')
    .select('id, chat_enabled')
    .eq('workspace_id', workspaceId)
    .eq('enabled', true);
  if (error || !data) return options;
  const known = new Set((data as Array<{ id: string; chat_enabled?: boolean | null }>)
    .filter((row) => row.chat_enabled !== false).map((row) => String(row.id).toLowerCase()));
  return withTopicDepartments(options, (id) => known.has(id));
}

/** The options with only the topics' departments that `keep` takes. */
export function withTopicDepartments(options: ChatTemplateOptions, keep: (id: string) => boolean): ChatTemplateOptions {
  if (!options.topics) return options;
  return {
    ...options,
    topics: options.topics.map((topic) => {
      if (!topic.departmentId || keep(topic.departmentId)) return topic;
      const { departmentId: _gone, ...rest } = topic;
      return rest;
    }),
  };
}
