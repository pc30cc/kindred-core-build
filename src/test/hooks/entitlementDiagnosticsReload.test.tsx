/**
 * Super Admin's plan diagnostics: a report read again after a failure is
 * shown without the failure's message.
 *
 * @vitest-environment jsdom
 */
import { afterEach, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { useEntitlementDiagnostics } from '@/hooks/useEntitlements';

afterEach(() => vi.unstubAllGlobals());

it('a successful reload takes the old error away', async () => {
  const answers = [
    new Response(JSON.stringify({ error: 'boom' }), { status: 500 }),
    new Response(JSON.stringify({ registrySize: 1, plansChecked: 1 }), { status: 200 }),
  ];
  vi.stubGlobal('fetch', vi.fn(async () => answers.shift()!));
  const { result } = renderHook(() => useEntitlementDiagnostics());
  await waitFor(() => expect(result.current.error).toBeTruthy());
  act(() => result.current.reload());
  await waitFor(() => expect(result.current.data).toBeTruthy());
  expect(result.current.error).toBeNull();
});
