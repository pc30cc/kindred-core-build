/**
 * A number confirmed on one page is confirmed on every other: the bar along
 * the bottom reads the status under the workspace's slug, the gate under its
 * id, and the bell counts its own notice.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

vi.mock('@/lib/api', () => ({ checkPhoneVerification: async () => ({ ok: true }) }));
const { phoneVerificationStatusKey, useCheckPhoneVerification } = await import('@/features/phone-verification/hooks');
afterEach(() => vi.clearAllMocks());

describe('a confirmed number', () => {
  it('has every copy of the status and the bell read again', async () => {
    const client = new QueryClient();
    const gate = { purpose: 'widget_access' as const, workspaceId: 'ws-1' };
    const bar = { purpose: 'widget_access' as const, workspaceSlug: 'acme' };
    const keys = [phoneVerificationStatusKey(gate), phoneVerificationStatusKey(bar), ['workspace-alerts', 'ws-1']];
    keys.forEach((key) => client.setQueryData(key, {}));
    const { result } = renderHook(() => useCheckPhoneVerification(gate), {
      wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
    });
    await act(async () => { await result.current.mutateAsync({ challengeId: 'c', code: '123456' }); });
    expect(keys.map((key) => client.getQueryState(key)?.isInvalidated)).toEqual([true, true, true]);
  });
});
