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
  /** Whose unsent messages the composers hold: the last person signed in. */
  const writer = useRef<string | null>(null);

  const identity = user?.id ?? null;

  useEffect(() => {
    if (isLoading) return;
    // The messages this person wrote and did not send go when somebody else
    // signs in. A session that ended by itself keeps them for their return;
    // their own sign-out drops them at once (AuthContext).
    if (identity) {
      if (writer.current && writer.current !== identity) clearComposerDrafts();
      writer.current = identity;
    }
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
      // And the realtime token, minted for them: the server refuses it every
      // channel of the next person.
      invalidateClientRealtimeCache();
    }
  }, [identity, isLoading, queryClient]);

  return <>{children}</>;
}

export default IdentityCacheBoundary;
