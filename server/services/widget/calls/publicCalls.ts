/**
 * What GET /api/widget/config says of calls (docs/visitor-widget/P7.md §5.1):
 * whether the chat may offer the call center's own calls and callback, and
 * whether a screen may be shown in a call of the chat, with the words both
 * need. The whole key is absent while neither is on.
 *
 * `actions` promises no call: which of voice, video and callback there are is
 * said by the call widget on the visitor's page, whose own server judges its
 * plan, the owner's switch, the team's presence and the site. `share` promises
 * no share either: the server decides again when a screen is to be shown.
 */
import type { ServerConfig } from '../../../config.js';
import { callParts, CALL_PARTS_OFF, type CallParts } from '../../../../shared/callScreenShare.js';
import type { CallWordKey } from '../../../../shared/widgetCallWords.js';
import { getPlatformCallCenterSettings } from '../../callCenter/settings.js';
import type { WidgetEntitlements } from '../entitlements.js';
import { visitorCallWords } from '../visitorWords.js';

/** The stylesheets of the two lazy modules: `actions` runtime-calls.css, `share` runtime-share.css. */
type CallStyleUrls = Readonly<Record<keyof CallParts, string | null>>;

export interface PublicCallsConfig extends CallParts {
  words: Record<CallWordKey, string>;
  /** Each only while its part is on. */
  styleUrl: string | null;
  shareStyleUrl: string | null;
}

/** The Super Admin's switch for sharing. One that cannot be read is off here: the server decides again when a screen is to be shown. */
async function platformSharesScreens(config: ServerConfig): Promise<boolean> {
  try {
    return (await getPlatformCallCenterSettings(config)).screen_share_enabled === true;
  } catch {
    return false;
  }
}

/** The parts that are on for visitors: nothing while the plan cannot be read or the chat is off. The platform's switch is asked only where it decides. */
export async function visitorCallParts(
  config: ServerConfig,
  entitlements: Pick<WidgetEntitlements, 'features'> | null | undefined,
  settings: Readonly<Record<string, unknown>> | null | undefined,
): Promise<CallParts> {
  if (settings?.chat_enabled === false) return CALL_PARTS_OFF;
  const parts = callParts(entitlements?.features, settings, true);
  return parts.share && !(await platformSharesScreens(config)) ? { ...parts, share: false } : parts;
}

export async function publicCallsConfig(config: ServerConfig, input: {
  entitlements: Pick<WidgetEntitlements, 'features'> | null | undefined;
  settings: Readonly<Record<string, unknown>> | null | undefined;
  language: string;
  styleUrls: CallStyleUrls;
}): Promise<PublicCallsConfig | null> {
  const parts = await visitorCallParts(config, input.entitlements, input.settings);
  if (!parts.actions && !parts.share) return null;
  return {
    ...parts,
    words: visitorCallWords(input.language).words,
    styleUrl: parts.actions ? input.styleUrls.actions : null,
    shareStyleUrl: parts.share ? input.styleUrls.share : null,
  };
}
