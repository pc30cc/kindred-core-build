/**
 * Which connection a turn (or a widget request) is about.
 *
 * This used to be "the workspace's newest un-revoked connection". That was
 * only ever right while a workspace could have one kind of connection: with a
 * WooCommerce store AND a WHMCS billing system in the same workspace, "newest"
 * silently pointed the shop's AI stage at the billing system (and the other
 * way round), bound shop customers against the wrong installation, and let a
 * link verifier strip every WHMCS link as an invented product URL.
 *
 * The rule now, in order — every step is PROVABLE, none is a guess:
 *
 *   1. The connection the visitor's identity is bound to (identity links are
 *      written against exactly one connection).
 *   2. The connection whose site the visitor is on. `pageOrigin` is the
 *      widget's page context, which server/routes/widget.ts only accepts when
 *      it matches the request Origin or the workspace's allowed domains. When
 *      two connections share a host (WHMCS under /billing, the shop at /), the
 *      longest matching base path wins. A page that belongs to a connection of
 *      ANOTHER family means this family is not in context for the turn.
 *   3. The only connection of the requested family. This is the legacy
 *      fallback (older widgets, non-widget channels): it is allowed only
 *      because it is unambiguous.
 *
 * Anything else is `ambiguous` and selects nothing.
 *
 * A store that is switched off in Plugins, or was disconnected, is never
 * selected, but it stays in the list: the chat is usually still on its pages,
 * and those visitors must not be answered from the workspace's other store
 * (`switched_off`).
 *
 * One SELECT per turn (listWorkspaceConnections) feeds every stage; the
 * selection itself is pure and unit-tested (src/test/commerce/connectionSelection.test.ts).
 */
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import type { CommerceConnectionRow } from './gateway.js';
import { getProviderDescriptor, type ProviderFamily } from './connectors/registry.js';
import { isSwitchedOff, type InstallationStatus } from './storeSwitch.js';

// external_store_id, platform_version: how a direct store (OpenCart) is
// called. last_error_code, last_error_at, rotated_at: what a read of a store
// compares its answer with, so that only a change is written
// (gateway.ts, whmcs/gateway.ts). One literal, so the typed client can parse it.
export const CONNECTION_SELECT_FIELDS =
  'id, workspace_id, installation_id, provider_type, store_id, store_name, approved_origin, capabilities, permissions, health, catalog_ready, revoked_at, protocol_version, created_at, external_store_id, platform_version, last_error_code, last_error_at, rotated_at, installation:workspace_plugin_installations(status)';

/** Live ones come first, so only stores left long ago can be cut off. */
const MAX_CONNECTIONS = 25;

export type SelectionReason = 'bound' | 'page_origin' | 'only_one' | 'other_site' | 'switched_off' | 'ambiguous' | 'none';

export interface SelectionInput {
  family: ProviderFamily;
  /** Validated page origin from the widget, if any. */
  pageOrigin?: string | null;
  /** Validated page path, if any — disambiguates two connections on one host. */
  pagePath?: string | null;
  /** Connection an identity link already names. */
  boundConnectionId?: string | null;
}

export interface SelectionResult {
  connection: CommerceConnectionRow | null;
  reason: SelectionReason;
}

/** A row of CONNECTION_SELECT_FIELDS, with the switch as `paused`. */
export function toConnectionRow({ installation, ...row }: CommerceConnectionRow & InstallationStatus): CommerceConnectionRow {
  return isSwitchedOff({ installation }) ? { ...row, paused: true } : row;
}

/** Every connection the workspace has or had, working or not (isConnectionOn), live ones first. */
export async function listWorkspaceConnections(config: ServerConfig, workspaceId: string): Promise<CommerceConnectionRow[]> {
  const sb = getServiceClient(config);
  const { data, error } = await sb
    .from('commerce_connections')
    .select(CONNECTION_SELECT_FIELDS)
    .eq('workspace_id', workspaceId)
    .order('revoked_at', { ascending: false, nullsFirst: true })
    .limit(MAX_CONNECTIONS);
  if (error) throw new Error(`commerce connection read failed: ${error.message}`);
  return ((data ?? []) as unknown as Array<CommerceConnectionRow & InstallationStatus>).map(toConnectionRow);
}

function originOf(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
}

function basePathOf(row: CommerceConnectionRow): string {
  try {
    const path = new URL(String(row.store_id || row.approved_origin)).pathname.replace(/\/+$/, '');
    return path || '';
  } catch {
    return '';
  }
}

function familyOf(row: CommerceConnectionRow): ProviderFamily | null {
  return getProviderDescriptor(row.provider_type)?.family ?? null;
}

function isDisconnected(row: Pick<CommerceConnectionRow, 'revoked_at' | 'health'>): boolean {
  return !!row.revoked_at || row.health === 'disconnected';
}

/** Connected and switched on: the only connections anything may be read from. */
export function isConnectionOn(row: Pick<CommerceConnectionRow, 'revoked_at' | 'health' | 'paused'>): boolean {
  return !isDisconnected(row) && row.paused !== true;
}

/** Whether a page lies under the connection's own address (all of the host, for one at its root). */
function covers(row: CommerceConnectionRow, pagePath: string | null | undefined): boolean {
  const base = basePathOf(row);
  return base === '' || pagePath === base || !!pagePath?.startsWith(`${base}/`);
}

/**
 * The connections a page can belong to: those of its host. One that no longer
 * works gives way to a working one of its family at the same address (the
 * site was connected again), and a disconnected one keeps only the pages
 * under its own address.
 */
function claimsOf(
  rows: readonly CommerceConnectionRow[],
  pageOrigin: string | null | undefined,
  pagePath: string | null | undefined,
): CommerceConnectionRow[] {
  const origin = originOf(pageOrigin);
  if (!origin) return [];
  const onHost = rows.filter((r) => originOf(r.approved_origin) === origin);
  const working = onHost.filter(isConnectionOn);
  return onHost.filter((r) => {
    if (isConnectionOn(r)) return true;
    if (isDisconnected(r) && !covers(r, pagePath)) return false;
    return !working.some((o) => familyOf(o) === familyOf(r) && basePathOf(o) === basePathOf(r));
  });
}

/** The connection a page belongs to, working or not, or null when no connection claims that site. */
export function connectionForPage(
  rows: readonly CommerceConnectionRow[],
  pageOrigin: string | null | undefined,
  pagePath: string | null | undefined,
): { row: CommerceConnectionRow | null; ambiguous: boolean } {
  const claims = claimsOf(rows, pageOrigin, pagePath);
  if (!claims.length) return { row: null, ambiguous: false };
  if (claims.length === 1) return { row: claims[0], ambiguous: false };

  if (typeof pagePath === 'string' && pagePath.startsWith('/')) {
    const matching = claims
      .filter((r) => covers(r, pagePath))
      .map((r) => ({ r, base: basePathOf(r) }))
      .sort((a, z) => z.base.length - a.base.length);
    if (matching.length && (matching.length === 1 || matching[0].base.length > matching[1].base.length)) {
      return { row: matching[0].r, ambiguous: false };
    }
  }
  return { row: null, ambiguous: true };
}

/** The page's own connection settles the turn, whether or not it can answer. */
function ofPage(row: CommerceConnectionRow): SelectionResult {
  return isConnectionOn(row) ? { connection: row, reason: 'page_origin' } : { connection: null, reason: 'switched_off' };
}

export function selectConnection(rows: readonly CommerceConnectionRow[], input: SelectionInput): SelectionResult {
  const candidates = rows.filter((r) => isConnectionOn(r) && familyOf(r) === input.family);

  if (input.boundConnectionId) {
    const bound = candidates.find((r) => r.id === input.boundConnectionId);
    if (bound) return { connection: bound, reason: 'bound' };
  }

  // A disconnected one holds its pages back from its own family only: once the
  // shop is gone, the billing system answers as if it had never been there.
  const sites = rows.filter((r) => !isDisconnected(r) || familyOf(r) === input.family);
  const page = connectionForPage(sites, input.pageOrigin, input.pagePath);
  if (page.row) return familyOf(page.row) === input.family ? ofPage(page.row) : { connection: null, reason: 'other_site' };
  if (page.ambiguous) {
    // Two connections on this host and the path did not settle it: only a
    // family with exactly one of them there is unambiguous.
    const sameFamily = claimsOf(sites, input.pageOrigin, input.pagePath).filter((r) => familyOf(r) === input.family);
    return sameFamily.length === 1 ? ofPage(sameFamily[0]) : { connection: null, reason: 'ambiguous' };
  }

  if (candidates.length === 1) return { connection: candidates[0], reason: 'only_one' };
  return { connection: null, reason: candidates.length ? 'ambiguous' : 'none' };
}
