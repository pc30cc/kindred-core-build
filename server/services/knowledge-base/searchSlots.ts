/**
 * How many help searches run at one time.
 *
 * A search (the widget's, the help center's and the instant answers) reads
 * a workspace's published articles, for the first two with their whole text
 * (foldedSearch.ts), on one of the few connections every request of this
 * process shares. So only KB_SEARCHES_AT_ONCE run together, and
 * KB_SEARCHES_PER_WORKSPACE of one workspace: a help center with a lot of
 * text never keeps the others' searches, or the rest of the API, waiting.
 * A search over that waits its turn for KB_SEARCH_WAIT_MS at most, holding no
 * connection, and is then given up: "try again shortly", never "nothing
 * found". An ordinary search takes a few milliseconds, so a visitor meets
 * none of this.
 *
 * The waiting line needs no limit of its own: the rate limits in front of
 * the routes (publicKbRateLimiter, publicKbGlobalCeiling, kbSuggestGlobalCeiling)
 * bound it.
 */

export const KB_SEARCHES_AT_ONCE = 4;
export const KB_SEARCHES_PER_WORKSPACE = 2;
export const KB_SEARCH_WAIT_MS = 3_000;

let total = 0;
const perWorkspace = new Map<string, number>();
const waiting: Array<{ workspaceId: string; start: () => void }> = [];

function isFree(workspaceId: string): boolean {
  return total < KB_SEARCHES_AT_ONCE && (perWorkspace.get(workspaceId) ?? 0) < KB_SEARCHES_PER_WORKSPACE;
}

function take(workspaceId: string): void {
  total++;
  perWorkspace.set(workspaceId, (perWorkspace.get(workspaceId) ?? 0) + 1);
}

/** Gives the slot back; the first in line that may run now takes it. */
function release(workspaceId: string): void {
  total--;
  const left = (perWorkspace.get(workspaceId) ?? 1) - 1;
  if (left > 0) perWorkspace.set(workspaceId, left);
  else perWorkspace.delete(workspaceId);
  const next = waiting.findIndex((w) => isFree(w.workspaceId));
  if (next >= 0) waiting.splice(next, 1)[0].start();
}

/** True once `workspaceId` has a slot, false when none came up in time. */
function acquire(workspaceId: string): Promise<boolean> {
  if (isFree(workspaceId)) {
    take(workspaceId);
    return Promise.resolve(true);
  }
  return new Promise((resolve) => {
    const entry = {
      workspaceId,
      start: () => {
        clearTimeout(timer);
        take(workspaceId);
        resolve(true);
      },
    };
    const timer = setTimeout(() => {
      waiting.splice(waiting.indexOf(entry), 1);
      resolve(false);
    }, KB_SEARCH_WAIT_MS);
    waiting.push(entry);
  });
}

/**
 * Runs `work` (the search's database reads) when `workspaceId` gets its turn;
 * null when no turn came up in time and nothing was read.
 */
export async function withKbSearchSlot<T>(workspaceId: string, work: () => Promise<T>): Promise<T | null> {
  const key = workspaceId.toLowerCase();
  if (!(await acquire(key))) return null;
  try {
    return await work();
  } finally {
    release(key);
  }
}
