import React, { createContext, useContext, useEffect, useState, useCallback } from 'react';
import type { AuthProvider, AuthSession, AuthUser } from '@/types/providers';
import { selfHostedAuthProvider } from '@/providers/selfHosted/auth';
import { runBeforeSignOut } from '@/features/auth/beforeSignOut';
import { unregisterNativePush } from '@/lib/push/nativePush';
import { toast } from '@/lib/toast';
import { clearEmailCache } from '@/lib/emailCache';
import { useSessionAcrossTabs } from './useSessionAcrossTabs';

interface AuthContextValue {
  user: AuthUser | null;
  session: AuthSession | null;
  isLoading: boolean;
  signUp: AuthProvider['signUp'];
  signIn: AuthProvider['signIn'];
  signOut: () => Promise<void>;
  resetPasswordRequest: AuthProvider['resetPasswordRequest'];
  updatePassword: AuthProvider['updatePassword'];
  /** Ask the server again whose session this is (a password reset ends them). */
  refreshSession: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

// Default to the first-party backend — can be swapped via props
export function AuthContextProvider({
  children,
  provider = selfHostedAuthProvider,
}: {
  children: React.ReactNode;
  provider?: AuthProvider;
}) {
  const [session, setSession] = useState<AuthSession | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    const unsubscribe = provider.onAuthStateChange((s) => {
      setSession(s);
      setIsLoading(false);
    });

    provider.getSession().then((s) => {
      setSession(s);
      setIsLoading(false);
    });

    return unsubscribe;
  }, [provider]);

  const handleGone = useCallback(() => setSession(null), []);
  useSessionAcrossTabs({ provider, userId: session?.user.id ?? null, isLoading, onSignedOut: handleGone });

  const refreshSession = useCallback(async () => {
    setSession(await provider.getSession());
  }, [provider]);

  const handleSignOut = useCallback(async () => {
    // Native only: retire THIS device's push token first, while the session
    // is still valid, so a signed-out phone stops receiving notifications.
    await unregisterNativePush();
    await runBeforeSignOut();

    // Only clear local session state when the provider actually confirms
    // the server-side session is gone — otherwise a real gs_session cookie
    // could remain valid while the UI falsely shows the user as signed
    // out (see src/providers/selfHosted/auth.ts's signOut() for why a
    // non-2xx response or a network failure is never treated as success).
    const { error } = await provider.signOut();
    if (error) {
      toast.error(error.message || 'Failed to sign out. Please try again.');
      return;
    }
    // Mailbox copies kept on this device belong to the signed-in user only.
    void clearEmailCache(null);
    setSession(null);
  }, [provider]);

  return (
    <AuthContext.Provider
      value={{
        user: session?.user ?? null,
        session,
        isLoading,
        signUp: provider.signUp.bind(provider),
        signIn: provider.signIn.bind(provider),
        signOut: handleSignOut,
        resetPasswordRequest: provider.resetPasswordRequest.bind(provider),
        updatePassword: provider.updatePassword.bind(provider),
        refreshSession,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    // During HMR, context can briefly be null — return safe loading defaults
    const noop = async () => ({ error: null }) as never;
    return {
      user: null, session: null, isLoading: true,
      signUp: noop, signIn: noop, signOut: async () => {},
      resetPasswordRequest: noop, updatePassword: noop, refreshSession: async () => {},
    } as unknown as AuthContextValue;
  }
  return ctx;
}
