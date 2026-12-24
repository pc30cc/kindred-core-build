/**
 * Accounts the platform has blocked (user_credentials.status 'disabled',
 * Super Admin → Users → Block).
 *
 * Their sessions end with the block (admin_set_user_block_status), but they
 * keep their memberships, so whatever picks a member to give work or news to
 * asks here too: chat routing, the call center, notifications by push and
 * e-mail, colleague calls. Suspension (workspace_members.suspended_at) is the
 * workspace's own rule and is read by each of them.
 *
 * Few accounts are ever blocked, so the whole list is read once a minute per
 * process and dropped on every process by the 'blocked' cache scope when it
 * changes. A list that cannot be read blocks nobody new: the last one read
 * stands, and it is asked again soon.
 */
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { onInvalidate, publishCacheInvalidation } from '../../lib/cacheBus.js';

const TTL_MS = 60_000;
const RETRY_MS = 10_000;
const PAGE = 1000;

let known: ReadonlySet<string> = new Set();
let freshUntil = 0;
let reading: Promise<ReadonlySet<string>> | null = null;
/** Counts invalidations: a read that began before one does not stand after it. */
let version = 0;

onInvalidate('blocked', () => {
  freshUntil = 0;
  reading = null;
  version += 1;
});

/** Someone was blocked or unblocked: every process reads the list again. */
export function blockedAccountsChanged(): void {
  publishCacheInvalidation(['blocked']);
}

async function read(config: ServerConfig, mine: number): Promise<ReadonlySet<string>> {
  try {
    const sb = getServiceClient(config);
    const ids = new Set<string>();
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await sb
        .from('user_credentials')
        .select('user_id')
        .eq('status', 'disabled')
        .order('user_id')
        .range(from, from + PAGE - 1);
      if (error) throw new Error(error.message);
      const rows = (data ?? []) as Array<{ user_id: string }>;
      for (const row of rows) ids.add(String(row.user_id));
      if (rows.length < PAGE) break;
    }
    if (mine === version) {
      known = ids;
      freshUntil = Date.now() + TTL_MS;
    }
    return ids;
  } catch (err) {
    if (mine === version) freshUntil = Date.now() + RETRY_MS;
    console.warn('[blocked-accounts] list not read:', err instanceof Error ? err.message : err);
    return known;
  }
}

/** The ids of every blocked account. Never throws. */
export async function blockedAccounts(config: ServerConfig): Promise<ReadonlySet<string>> {
  if (Date.now() < freshUntil) return known;
  if (!reading) {
    const mine: Promise<ReadonlySet<string>> = read(config, version).finally(() => {
      if (reading === mine) reading = null;
    });
    reading = mine;
  }
  return reading;
}

/** Whether this account is blocked. Never throws. */
export async function isAccountBlocked(config: ServerConfig, userId: string): Promise<boolean> {
  return (await blockedAccounts(config)).has(userId);
}
