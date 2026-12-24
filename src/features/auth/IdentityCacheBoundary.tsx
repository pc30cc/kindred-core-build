/**
 * Clears every client-side cache when the signed-in identity changes.
 *
 * Without this, logging out as an operator and back in as an owner keeps the
 * previous user's react-query entries (workspace role, memberships,
 * entitlements, ...) alive, so the UI keeps rendering the operator's
 * restrictions until a hard refresh. Role-derived gating must never survive an
 * identity switch.
 */
import { useEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useAuth } from './AuthContext';
import { clearEffectiveEntitlementsCache } from '@/hooks/useEntitlements';
import { clearComposerDrafts } from '@/lib/composerDrafts';
import { invalidateClientRealtimeCache } from '@/realtime/resolveClientRealtimeProvider';

export function IdentityCacheBoundary({ children }: { children: React.ReactNode }) {
  const { user, isLoading } = useAuth();
  const queryClient = useQueryClient();
  const lastIdentity = useRef<string | null | undefined>(undefined);

  const identity = user?.id ?? null;

  useEffect(() => {
    if (isLoading) return;
    if (lastIdentity.current === undefined) {
      lastIdentity.current = identity;
      return;
    }
    if (lastIdentity.current !== identity) {
      lastIdentity.current = identity;
      queryClient.cancelQueries();
      queryClient.clear();
      // The plan snapshot lives outside react-query; it goes with the identity too.
      clearEffectiveEntitlementsCache();
      // So do the messages this person wrote and did not send.
      clearComposerDrafts();
      // And the realtime token, minted for them: the server refuses it every
      // channel of the next person.
      invalidateClientRealtimeCache();
    }
  }, [identity, isLoading, queryClient]);

  return <>{children}</>;
}

export default IdentityCacheBoundary;
