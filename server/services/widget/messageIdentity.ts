/**
 * The contact details a message carries: visitor_name / visitor_email /
 * visitor_phone on POST /message, what the site passed with identify()
 * (docs/WIDGET_PUBLIC_API.md). They are what the pre-chat form would have
 * given, so they are stored the same way (mergeVisitorIdentity, never as a
 * proof): on the visitor's own contact, an address another contact holds
 * only noted there.
 *
 * The widget sends them with every message, so only what the contact is
 * missing is passed on, and nothing is written once it has them. A field the
 * contact already has stays as it is, and what the team took off it stays off.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import type { ServerConfig } from '../../config.js';
import { ANON_CONTACT_NAME } from './anonymousContact.js';
import { isRemovedByTeam, normalizeEmail, normalizePhone, sameIdentifier, unverifiedKey } from './claimedIdentity.js';
import { mergeVisitorIdentity, type PreChatIdentityInput } from './identityMerge.js';
import { findVisitorContact } from './visitorContact.js';

interface OwnContact {
  id: string;
  name: string | null;
  email: string | null;
  phone: string | null;
  metadata: Record<string, unknown> | null;
}

/** The typed details the contact neither has nor has noted, or null when there are none. */
function missingDetails(own: OwnContact | null, typed: PreChatIdentityInput): PreChatIdentityInput | null {
  const name = typed.name?.trim() || null;
  const email = normalizeEmail(typed.email);
  const phone = normalizePhone(typed.phone);
  const meta = own?.metadata || {};
  const missing = {
    name: name !== own?.name && (!own?.name || own.name === ANON_CONTACT_NAME) ? name : null,
    email: !own?.email && !sameIdentifier('email', meta[unverifiedKey('email')], email) && !isRemovedByTeam(own, 'email', email) ? email : null,
    phone: !own?.phone && !sameIdentifier('phone', meta[unverifiedKey('phone')], phone) && !isRemovedByTeam(own, 'phone', phone) ? phone : null,
  };
  return missing.name || missing.email || missing.phone ? missing : null;
}

/**
 * Store the details a message carries. `visitorId` is the SIGNED visitor id.
 * Never throws: the message matters more than its sender's details, and the
 * next one carries them again.
 */
export async function storeMessageIdentity(
  config: ServerConfig,
  sb: SupabaseClient,
  input: {
    workspaceId: string;
    visitorId: string;
    details: PreChatIdentityInput;
    ipAddress?: string | null;
    cfCountry?: string | null;
  },
): Promise<void> {
  const { workspaceId, visitorId, details } = input;
  if (!(details.name || details.email || details.phone)) return;
  try {
    const own = await findVisitorContact<OwnContact>(sb, workspaceId, visitorId, 'id, name, email, phone, metadata');
    const identity = missingDetails(own, details);
    if (!identity) return;
    await mergeVisitorIdentity(config, sb, {
      workspaceId,
      visitorId,
      identity,
      method: 'prechat',
      ipAddress: input.ipAddress ?? null,
      cfCountry: input.cfCountry ?? null,
    });
  } catch (err) {
    console.warn('[widget-message] contact details not stored:', err instanceof Error ? err.message : err);
  }
}
