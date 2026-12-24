/** POST /api/contacts/bulk-delete takes at most 1000 ids: a larger selection goes out in groups. */
import { describe, it, expect, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';

const bulkDelete = vi.hoisted(() => vi.fn(async (ids: string[]) => ({ deleted: ids.length })));
vi.mock('@/lib/contacts-api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/contacts-api')>()),
  contactsApi: { bulkDelete },
}));

import { useBulkDeleteContacts } from '@/hooks/useContacts';

describe('useBulkDeleteContacts', () => {
  it('splits the ids and adds up what was deleted', async () => {
    const client = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    const { result } = renderHook(() => useBulkDeleteContacts(), { wrapper });
    const ids = Array.from({ length: 2300 }, (_, i) => `c-${i}`);
    await expect(result.current.mutateAsync(ids)).resolves.toEqual({ deleted: 2300 });
    expect(bulkDelete.mock.calls.map(([group]) => group.length)).toEqual([1000, 1000, 300]);
    expect(bulkDelete.mock.calls.flatMap(([group]) => group)).toEqual(ids);
  });
});
