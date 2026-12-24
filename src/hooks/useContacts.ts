import { useEffect } from 'react';
import { resolveClientRealtimeProvider } from '@/realtime';
import type { RealtimeSubscription } from '@/realtime/types';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import type { Contact } from '@/types/models';
import { contactsApi, isPlanLockedError, type ContactLockFields } from '@/lib/contacts-api';
import { CONTACT_ROW_LIMITS } from '../../shared/contactRow';
import { shouldRetryQuery } from '@/lib/queryRetry';

/** A contact as the list returns it: `locked` when over the plan's limit (redacted). */
export type ListedContact = Contact & ContactLockFields;
import { invalidateThrottled } from '@/realtime/invalidationThrottle';

// Reads/writes below go through server/routes/contacts.ts (gs_session
// cookie + service_role) rather than direct supabase.from() calls — the
// dashboard's browser session no longer carries a Supabase Auth JWT, so
// auth.uid()-scoped RLS on a direct query would silently return/write
// nothing (reads), or — for the old direct update/delete calls, which
// carried no workspace check of their own — accept a bare id with no
// tenant validation at all (writes).

/** Signed commerce profile changes refresh both list and open contact views. */
function useContactUpdates(workspaceId: string | undefined) {
  const qc = useQueryClient();
  useEffect(() => {
    if (!workspaceId) return;
    let cancelled = false;
    let subscription: RealtimeSubscription | undefined;
    void (async () => {
      const provider = await resolveClientRealtimeProvider(workspaceId);
      if (cancelled) return;
      const sub = await provider.subscribe(`ws:${workspaceId}:inbox`, {
        onEvent: payload => {
          if (payload?.kind !== 'contact_updated' || payload.workspace_id !== workspaceId) return;
          // Throttled like every other inbox invalidation: a commerce sync can
          // emit a burst of contact_updated events, and invalidateQueries()
          // does not dedupe — each one would refetch the lists again.
          invalidateThrottled(qc, ['contacts', workspaceId]);
          invalidateThrottled(qc, ['contact', payload.contact_id]);
          invalidateThrottled(qc, ['contact-conversations', payload.contact_id]);
          invalidateThrottled(qc, ['conversations', workspaceId]);
        },
      });
      if (cancelled) sub.unsubscribe();
      else subscription = sub;
    })().catch(() => { /* polling below remains available */ });
    return () => { cancelled = true; subscription?.unsubscribe(); };
  }, [workspaceId, qc]);
}

export function useContacts(workspaceId: string | undefined) {
  useContactUpdates(workspaceId);
  return useQuery({
    queryKey: ['contacts', workspaceId],
    queryFn: () => contactsApi.list(workspaceId!) as Promise<ListedContact[]>,
    enabled: !!workspaceId,
    refetchInterval: 10_000,
  });
}

export function useContact(id: string | undefined) {
  const query = useQuery({
    queryKey: ['contact', id],
    queryFn: () => contactsApi.get(id!) as Promise<Contact | null>,
    enabled: !!id,
    // A contact locked by the plan (403 contact_locked) stays locked until an
    // upgrade or a delete: no retries, and a slower re-check.
    retry: (count, err) => !isPlanLockedError(err) && shouldRetryQuery(count, err),
    refetchInterval: (q) => (isPlanLockedError(q.state.error) ? 60_000 : 10_000),
  });
  useContactUpdates(query.data?.workspace_id);
  return query;
}

export function useContactConversations(contactId: string | undefined) {
  return useQuery({
    queryKey: ['contact-conversations', contactId],
    queryFn: () => contactsApi.getConversations(contactId!),
    enabled: !!contactId,
    retry: (count, err) => !isPlanLockedError(err) && shouldRetryQuery(count, err),
  });
}

export function useCreateContact(workspaceId: string | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (contact: Partial<Contact>) => {
      // Canonical TS-first chokepoint: POST /api/contacts on the
      // self-hosted server enforces max_contacts via requireLimit.
      return await contactsApi.create({
        workspace_id: workspaceId!,
        // A field left empty is no value: the server refuses '' as an e-mail.
        email: contact.email?.trim() || null,
        name: contact.name?.trim() || null,
        phone: contact.phone?.trim() || null,
        // No avatar field: a contact avatar is only ever stored by an
        // ingest path, which writes its canonical storage key.
        tags: contact.tags ?? [],
        notes: contact.notes ?? null,
        metadata: contact.metadata ?? {},
      });
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['contacts', workspaceId] }),
  });
}

/** Characters of one import request: well below what the API takes, at two bytes each. */
const IMPORT_REQUEST_CHARS = 10_000_000;

/** An import in requests the API takes: CONTACT_ROW_LIMITS.rows contacts at most, and not too long. */
function importRequests<T>(rows: T[]): T[][] {
  const requests: T[][] = [];
  let chars = Infinity;
  for (const row of rows) {
    const length = JSON.stringify(row).length;
    const current = requests[requests.length - 1];
    if (current && current.length < CONTACT_ROW_LIMITS.rows && chars + length <= IMPORT_REQUEST_CHARS) {
      current.push(row);
      chars += length;
    } else {
      requests.push([row]);
      chars = length;
    }
  }
  return requests;
}

export function useBulkCreateContacts(workspaceId: string | undefined) {
  const qc = useQueryClient();
  return useMutation({
    /**
     * `failed` and `error` when a later request of a long file was refused:
     * the contacts of the ones before it are in, `failed` rows are not.
     */
    mutationFn: async (contacts: Partial<Contact>[]) => {
      const done: { inserted: number; duplicates: number; failed: number; error?: unknown } = { inserted: 0, duplicates: 0, failed: 0 };
      // Canonical TS-first chokepoint: POST /api/contacts/bulk
      // enforces max_contacts as all-or-nothing per request, and leaves out
      // the people the workspace already has.
      const requests = importRequests(contacts.map((c) => ({
        email: c.email ?? null,
        name: c.name ?? null,
        phone: c.phone ?? null,
        tags: c.tags ?? [],
        notes: c.notes ?? null,
        metadata: c.metadata ?? {},
      })));
      for (const [i, rows] of requests.entries()) {
        try {
          const result = await contactsApi.bulkCreate(workspaceId!, rows);
          done.inserted += result.inserted;
          done.duplicates += result.skipped_duplicates;
        } catch (error) {
          if (i === 0) throw error;
          return { ...done, failed: requests.slice(i).reduce((n, r) => n + r.length, 0), error };
        }
      }
      return done;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['contacts', workspaceId] }),
  });
}

export function useUpdateContact() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...updates }: Partial<Contact> & { id: string }) => contactsApi.update(id, updates),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['contacts'] });
      qc.invalidateQueries({ queryKey: ['contact'] });
      // The Inbox shows the contact's name and address with each conversation.
      qc.invalidateQueries({ queryKey: ['conversations'] });
    },
  });
}

export function useDeleteContact() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => contactsApi.delete(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['contacts'] }),
  });
}

/** The most ids POST /api/contacts/bulk-delete takes in one call. */
const BULK_DELETE_MAX = 1000;

export function useBulkDeleteContacts() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (ids: string[]) => {
      let deleted = 0;
      for (let i = 0; i < ids.length; i += BULK_DELETE_MAX) {
        deleted += (await contactsApi.bulkDelete(ids.slice(i, i + BULK_DELETE_MAX))).deleted;
      }
      return { deleted };
    },
    // Also after a failure: groups before it may be gone, and a contact a
    // colleague deleted meanwhile leaves the list (and with it the selection).
    onSettled: () => qc.invalidateQueries({ queryKey: ['contacts'] }),
  });
}
