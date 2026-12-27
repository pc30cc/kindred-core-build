/**
 * What a visitor of a workspace can do with their chat
 * (docs/visitor-widget/P6.md): what GET /api/widget/config says of it, and
 * the fresh answer a route asks for before it acts. shared/widgetControls.ts
 * is the rule; the platform's own switch of the two mails
 * (shared/visitorEmail.ts) is applied here and nowhere else.
 */
import type { ServerConfig } from '../../../config.js';
import { getServiceClient } from '../../../supabase.js';
import { VISITOR_EMAIL_FEATURES_ENABLED } from '../../../../shared/visitorEmail.js';
import {
  CONTROL_MAIL_PARTS, CONTROL_PARTS_OFF, CONTROL_SWITCHES, controlParts, controlsShown, publicControlWords, publicRatingStyle,
  type ControlPart, type ControlParts, type PublicControls,
} from '../../../../shared/widgetControls.js';
import { resolveWidgetCapability, type WidgetEntitlements } from '../entitlements.js';
import { visitorControlWords } from '../visitorWords.js';

/** The parts that are on for visitors: nothing while the plan cannot be read or the chat is off. */
export function visitorControlParts(
  entitlements: Pick<WidgetEntitlements, 'features'> | null | undefined,
  settings: Readonly<Record<string, unknown>> | null | undefined,
): ControlParts {
  return settings?.chat_enabled === false ? CONTROL_PARTS_OFF : controlParts(entitlements?.features, settings, VISITOR_EMAIL_FEATURES_ENABLED);
}

/**
 * `config.controls`, or null while there is nothing to say. `needed`: another
 * feature puts an item into the chat's menu (docs/visitor-widget/P6.md §6.2)
 * and the template draws no menu itself; the key then comes with every part
 * off, for its words and stylesheet.
 */
export function publicControlsConfig(input: {
  entitlements: Pick<WidgetEntitlements, 'features'> | null | undefined;
  settings: Readonly<Record<string, unknown>> | null | undefined;
  templateId: string;
  language: string;
  styleUrl: string | null;
  printStyleUrl: string | null;
  needed?: boolean;
}): PublicControls | null {
  const parts = visitorControlParts(input.entitlements, input.settings);
  if (!controlsShown(parts, input.templateId) && !input.needed) return null;
  const rating = publicRatingStyle(parts, input.templateId);
  return {
    menu: parts.menu,
    window: parts.window,
    end: parts.end,
    export: parts.export,
    ...(parts.transcript ? { transcript: true as const } : {}),
    ...(rating ? { rating } : {}),
    words: publicControlWords(visitorControlWords(input.language).words, parts),
    styleUrl: input.styleUrl,
    ...(parts.export ? { printStyleUrl: input.printStyleUrl } : {}),
  };
}

/**
 * Whether a workspace has one part NOW: its row and its plan, read for this
 * request. `unread` when either cannot be (the caller answers 503 and does
 * nothing); before migration 465 there is no column, and the part is off.
 */
export async function controlPartNow(config: ServerConfig, workspaceId: string, part: ControlPart): Promise<'on' | 'off' | 'unread'> {
  if (CONTROL_MAIL_PARTS.includes(part) && !VISITOR_EMAIL_FEATURES_ENABLED) return 'off';
  const { data, error } = await getServiceClient(config).from('widget_settings').select('*').eq('workspace_id', workspaceId).maybeSingle();
  if (error) return 'unread';
  const row = (data ?? {}) as Record<string, unknown>;
  if (row.chat_enabled === false || row[CONTROL_SWITCHES[part].column] !== true) return 'off';
  let readable = true;
  const given = await resolveWidgetCapability(config, workspaceId, CONTROL_SWITCHES[part].planKey, () => { readable = false; });
  return !readable ? 'unread' : given ? 'on' : 'off';
}
