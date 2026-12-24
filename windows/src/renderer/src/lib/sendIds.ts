const HOUR_MS = 60 * 60_000

/**
 * The id something composed goes out under. A send whose answer never came
 * may still have arrived, and the server knows a repeat only by its id: the
 * same words for the same place keep theirs until they went out, and anything
 * changed is a new one. A while after its last try (an hour, unless told
 * otherwise) an id is forgotten: the same words by then are something said again.
 */
export function createSendIds(keepMs = HOUR_MS) {
  const open = new Map<string, { id: string; at: number }>()
  return {
    /** Taken for every try, the first included. */
    idFor(...content: unknown[]): string {
      const now = Date.now()
      for (const [k, v] of open) if (now - v.at > keepMs) open.delete(k)
      const key = JSON.stringify(content)
      const id = open.get(key)?.id ?? crypto.randomUUID()
      open.set(key, { id, at: now })
      return id
    },
    /** It went out: the same words again are a new thing to send. */
    sent(...content: unknown[]): void {
      open.delete(JSON.stringify(content))
    },
  }
}
