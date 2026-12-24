/**
 * Complete reads of what a crawl stored, and writes that did happen. A call
 * that fails is thrown, never taken for the end of the rows or for done: a
 * crawl is only finished, scored and shown on what was really read and stored.
 */
import { readRowsByKey, type KeyedRowsRead } from '../../lib/pagedRows.js';

const IDS_PER_READ = 500;

/** Every row of a read, page by page by its unique key (`keyPage`), however many rows are updated meanwhile. */
export async function readEveryRow<T>(what: string, key: keyof T & string, read: KeyedRowsRead<T>): Promise<T[]> {
  const { data, error } = await readRowsByKey<T>(key, read);
  if (error) throw new Error(`seo_read_failed: ${what}: ${error.message}`);
  return data;
}

/** The rows of a set of ids, chunk by chunk. */
export async function readByIds<T>(
  what: string,
  ids: string[],
  read: (chunk: string[]) => PromiseLike<{ data: unknown; error: { message?: string } | null }>,
): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += IDS_PER_READ) {
    const { data, error } = await read(ids.slice(i, i + IDS_PER_READ));
    if (error) throw new Error(`seo_read_failed: ${what}: ${error.message}`);
    out.push(...((data || []) as T[]));
  }
  return out;
}

/** Throws when the database refused this read or write. */
export function mustSucceed(what: string, error: { message?: string } | null): void {
  if (error) throw new Error(`seo_storage_failed: ${what}: ${error.message}`);
}
