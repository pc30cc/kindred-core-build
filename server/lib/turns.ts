/**
 * One piece of work at a time per key, in the order it was asked for, in this
 * process: for a look-up followed by a write that nothing in the database
 * holds together. Never around work that takes a turn of the same key itself:
 * it would wait for its own end.
 */
const turns = new Map<string, Promise<unknown>>();

export async function inTurn<T>(key: string, work: () => Promise<T>): Promise<T> {
  const turn = (turns.get(key) ?? Promise.resolve()).then(work);
  const settled = turn.catch(() => undefined);
  turns.set(key, settled);
  try {
    return await turn;
  } finally {
    if (turns.get(key) === settled) turns.delete(key);
  }
}
