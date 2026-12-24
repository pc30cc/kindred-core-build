/**
 * Telegram department routing.
 *
 * When a workspace runs several departments, the visitor's FIRST real
 * message (not a menu tap) is answered with a department picker so the
 * thread reaches the right team. Workspaces without departments keep the
 * exact previous behavior: the message simply lands in the shared inbox.
 *
 * State lives on `conversations.metadata`:
 *   - department_pending: 'true' while the picker is waiting for a tap
 *   - department_id / department_name: the chosen department
 *   - routing_pending: nobody is given the chat before the tap, for at most
 *     two minutes: as the widget waits for its form (chatRoutingPrechat.ts)
 *
 * Only chat-capable, visible departments are offered (the same resolver the
 * widget uses), so an empty or unreachable department is never shown.
 */

import type { ServerConfig } from '../../../config.js';
import { deferRoutingForPrechat } from '../../chatRoutingPrechat.js';
import { patchConversationMetadata } from '../../conversationMetadata.js';
import { getServiceClient } from '../../../supabase.js';
import { recordConversationEvent } from '../../conversationEvents.js';
import {
  resolveWidgetVisibleDepartments,
  type VisibleDepartment,
} from '../../calls/departments.js';
import { channelThreadKey } from '../threadKey.js';
import { channelHasMenu, normalizeLocale, resolveLocalizedMessage, type TelegramSettings } from './settings.js';
import { buildListScreen, buildMainMenu, escapeHtml, type ScreenView } from './menu.js';

type PickerStrings = { title: string; hint: string; confirmed: (name: string) => string; changed: string };

/** Every picker string is operator-authored per locale (plugin settings). */
function strings(
  settings: TelegramSettings,
  locale?: string | null,
  fallback?: string | null,
): PickerStrings {
  const get = (key: 'deptTitle' | 'deptHint' | 'deptConfirmed' | 'deptChange') =>
    resolveLocalizedMessage(settings, locale, key, fallback);
  return {
    title: get('deptTitle'),
    hint: get('deptHint'),
    confirmed: (name) => get('deptConfirmed').replace('{department}', `<b>${escapeHtml(name)}</b>`),
    changed: get('deptChange'),
  };
}

/** The button that opens the list on WhatsApp: the question itself is too long for its 20 characters. */
const OPENERS = { en: 'Choose a department', fa: 'انتخاب بخش', tr: 'Departman seçin' };

export type TelegramScreen = { text: string; replyMarkup: Record<string, unknown> };

/** Inline keyboard listing the departments, one per row (readable labels). */
function buildDepartmentPicker(
  settings: TelegramSettings,
  departments: VisibleDepartment[],
  locale: string | null | undefined,
  fallback: string | null | undefined,
  view: ScreenView,
): TelegramScreen {
  const s = strings(settings, locale, fallback);
  return buildListScreen(settings, locale, fallback, view, {
    title: s.title,
    hint: s.hint,
    opener: OPENERS[normalizeLocale(locale) ?? normalizeLocale(fallback) ?? 'en'],
    entries: departments.map((d) => ({ title: d.name, mark: '🏷', data: `tg:dept:${d.id}` })),
    pageData: 'tg:dept:p:',
  });
}

async function readConversation(
  config: ServerConfig,
  conversationId: string,
): Promise<{ operator: string | null; meta: Record<string, unknown> }> {
  const sb = getServiceClient(config);
  const { data } = await sb
    .from('conversations')
    .select('assigned_to, metadata')
    .eq('id', conversationId)
    .maybeSingle();
  const row = data as { assigned_to?: string | null; metadata?: Record<string, unknown> | null } | null;
  return { operator: row?.assigned_to ?? null, meta: row?.metadata || {} };
}

/** Answers whether it was stored. */
async function patchConversationMeta(
  config: ServerConfig,
  conversationId: string,
  patch: Record<string, unknown>,
): Promise<boolean> {
  // Reachable from the vNext path (Telegram conversations are AI-managed),
  // so the merge happens server-side and only touches the picker keys.
  return patchConversationMetadata(config, conversationId, patch);
}

/**
 * Decides whether this conversation still needs a department choice and, if
 * so, returns the picker screen to deliver. Returns null for the "no
 * departments" mode, for a single department (auto-assigned silently), for
 * a thread that already carries a department, and on a channel without
 * buttons (X): there the choice could never be made, so the thread is not
 * marked as waiting for one and reaches the whole team.
 * Never throws — routing UX must never break message delivery.
 */
export async function resolveDepartmentPickerScreen(
  config: ServerConfig,
  args: {
    provider: string;
    settings: TelegramSettings;
    workspaceId: string;
    conversationId: string;
    locale?: string | null;
    fallbackLocale?: string | null;
  },
): Promise<TelegramScreen | null> {
  try {
    const { operator, meta } = await readConversation(config, args.conversationId);
    if (meta.department_id) return null;
    if (meta.department_pending === 'true') return null;

    const visible = await resolveWidgetVisibleDepartments(config, args.workspaceId, 'chat');
    if (visible.length === 0) return null;

    if (visible.length === 1) {
      // Single department: no question to ask, just route the thread.
      await assignConversationDepartment(config, {
        workspaceId: args.workspaceId,
        conversationId: args.conversationId,
        department: visible[0],
        auto: true,
      });
      return null;
    }

    if (!channelHasMenu(args.provider)) return null;

    await patchConversationMeta(config, args.conversationId, { department_pending: 'true' });
    if (!operator) await deferRoutingForPrechat(config, args.workspaceId, args.conversationId);
    return buildDepartmentPicker(args.settings, visible, args.locale, args.fallbackLocale, { provider: args.provider });
  } catch (err) {
    console.warn('[telegram] department picker error:', err instanceof Error ? err.message : err);
    return null;
  }
}

/** Persists the chosen department on the conversation + timeline. Answers whether it was stored. */
export async function assignConversationDepartment(
  config: ServerConfig,
  args: {
    workspaceId: string;
    conversationId: string;
    department: { id: string; name: string };
    auto?: boolean;
  },
): Promise<boolean> {
  const stored = await patchConversationMeta(config, args.conversationId, {
    department_id: args.department.id,
    department_name: args.department.name,
    department_pending: 'false',
    department_source: args.auto ? 'auto' : 'visitor',
  });
  if (!stored) return false;
  void recordConversationEvent(config, {
    workspaceId: args.workspaceId,
    conversationId: args.conversationId,
    eventType: 'department_assigned',
    actorType: 'visitor',
    actorId: null,
    payload: {
      department_id: args.department.id,
      department_name: args.department.name,
      source: args.auto ? 'auto' : 'telegram_picker',
    },
  });
  return true;
}

/**
 * Handles a `tg:dept:<id>` inline tap: validates the department is still
 * visible, stores it, gives a chat that waited for it to that department and
 * returns the confirmation screen. Nobody is promised an answer to a question
 * whose conversation is over: there the main menu asks the customer to write.
 */
export async function applyDepartmentChoice(
  config: ServerConfig,
  args: {
    provider: string;
    settings: TelegramSettings;
    workspaceId: string;
    conversationId: string | null;
    departmentId: string;
    locale?: string | null;
    fallbackLocale?: string | null;
  },
): Promise<TelegramScreen | null> {
  const s = strings(args.settings, args.locale, args.fallbackLocale);
  const visible = await resolveWidgetVisibleDepartments(config, args.workspaceId, 'chat').catch(
    () => [] as VisibleDepartment[],
  );
  const chosen = visible.find((d) => d.id === args.departmentId);
  if (!chosen) {
    if (!visible.length) return buildMainMenu(args.settings, args.locale, args.fallbackLocale);
    return buildDepartmentPicker(args.settings, visible, args.locale, args.fallbackLocale, { provider: args.provider });
  }
  const stored = !!args.conversationId && await assignConversationDepartment(config, {
    workspaceId: args.workspaceId,
    conversationId: args.conversationId,
    department: chosen,
  });
  if (!stored) return buildMainMenu(args.settings, args.locale, args.fallbackLocale);
  if ((await readConversation(config, args.conversationId)).meta.routing_pending === true) {
    // chatRouting.ts imports the bot's screens; loaded when first needed.
    const { routeConversationToOperator } = await import('../../chatRouting.js');
    void routeConversationToOperator(config, { workspaceId: args.workspaceId, conversationId: args.conversationId });
  }
  return {
    text: s.confirmed(chosen.name),
    replyMarkup: {
      inline_keyboard: [[{ text: `🗂 ${s.changed}`, callback_data: 'tg:dept' }]],
    },
  };
}

/**
 * Re-opens the picker (used by the "change department" button), or turns its
 * page. The button may be older than the departments: with nothing left to
 * choose from it leads to the main menu, not to silence.
 */
export async function reopenDepartmentPicker(
  config: ServerConfig,
  args: { settings: TelegramSettings; workspaceId: string; locale?: string | null; fallbackLocale?: string | null; view: ScreenView },
): Promise<TelegramScreen | null> {
  const visible = await resolveWidgetVisibleDepartments(config, args.workspaceId, 'chat').catch(
    () => [] as VisibleDepartment[],
  );
  if (visible.length < 2) return buildMainMenu(args.settings, args.locale, args.fallbackLocale);
  return buildDepartmentPicker(args.settings, visible, args.locale, args.fallbackLocale, args.view);
}

/**
 * The running conversation of a chat, for a button pressed in it. `userRef`:
 * the person's other id, where the messenger has one; under it is found who
 * hides the number their conversation goes by, or shows it now.
 */
export async function findTelegramConversationId(
  config: ServerConfig,
  args: { provider: string; workspaceId: string; integrationId: string; chatId: string; userRef?: string | null },
): Promise<string | null> {
  const sb = getServiceClient(config);
  const newest = async (metadata: Record<string, unknown>, contactId?: string): Promise<string | null> => {
    let running = sb
      .from('conversations')
      .select('id')
      .eq('workspace_id', args.workspaceId)
      .contains('metadata', metadata)
      .in('status', ['open', 'pending', 'resolved']);
    if (contactId) running = running.eq('contact_id', contactId);
    const { data } = await running.order('updated_at', { ascending: false }).limit(1).maybeSingle();
    return (data as { id: string } | null)?.id ?? null;
  };

  const found = await newest({ channel_thread_key: channelThreadKey(args.provider, args.integrationId, args.chatId) });
  if (found || !args.userRef) return found;
  const { data: contact } = await sb
    .from('contacts')
    .select('id')
    .eq('workspace_id', args.workspaceId)
    .contains('metadata', { channel: args.provider, channel_user_ref: args.userRef })
    .limit(1)
    .maybeSingle();
  return contact ? newest({ channel_integration_id: args.integrationId }, (contact as { id: string }).id) : null;
}
