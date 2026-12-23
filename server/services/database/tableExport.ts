/**
 * A table's rows for Super Admin → Database's exports (the JSON backup, the
 * SQL dump, the one-click migration), a page at a time.
 *
 * Pages follow the table's primary key, each from the last key of the one
 * before (admin_export_table_page, migration 331b): every row that is there
 * for the whole export is read exactly once, whatever is written meanwhile.
 * Paging by offset cannot promise that.
 */
import type { SupabaseClient } from '@supabase/supabase-js';

interface TablePage {
  rows: Record<string, unknown>[];
  next: string[] | null;
}

/**
 * Yields the non-empty pages of `table` (a table of public, or
 * 'billing_v2_archive.<table>'). Throws, naming the table, when a page cannot
 * be read: an export must never quietly miss rows.
 */
export async function* exportTablePages(
  sb: SupabaseClient,
  actorId: string,
  table: string,
  pageSize: number,
): AsyncGenerator<Record<string, unknown>[]> {
  let after: string[] | null = null;
  for (;;) {
    const { data, error } = await sb.rpc('admin_export_table_page', {
      _actor_user_id: actorId,
      _table: table,
      _limit: pageSize,
      _after: after,
    });
    if (error) throw new Error(`${table}: ${error.message}`);
    const page = data as TablePage | null;
    if (!page || !Array.isArray(page.rows)) throw new Error(`${table}: no answer for a page`);
    if (page.rows.length > 0) yield page.rows;
    if (page.rows.length < pageSize || !page.next) return;
    after = page.next;
  }
}
