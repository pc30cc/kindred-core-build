import React, { createContext, useContext, useEffect, useRef, useState, useCallback } from 'react';
import type { AuthProvider, AuthSession, AuthUser } from '@/types/providers';
import { selfHostedAuthProvider } from '@/providers/selfHosted/auth';
import { runBeforeSignOut } from '@/features/auth/beforeSignOut';
import { unregisterNativePush } from '@/lib/push/nativePush';
import { toast } from '@/lib/toast';
import { readableError } from '@/lib/errorText';
import { clearEmailCache } from '@/lib/emailCache';
import { clearComposerDrafts } from '@/lib/composerDrafts';
import { useSessionAcrossTabs } from './useSessionAcrossTabs';
import { askFirst } from '@/features/unsaved/unsavedChanges';
import { clearSignedOut, markSignedOut, signedOutByHand } from './signedOutByHand';

interface AuthContextValue {
  user: AuthUser | null;
  session: AuthSession | null;
  isLoading: boolean;
  /** The session check keeps failing: still loading, and asked again on its own. */
  sessionUnreachable: boolean;
  /** The session that was open here ended by itself, not by the person's own sign-out. */
  sessionEnded: boolean;
  /** Asks for the session again now. */
  retrySession: () => void;
  signUp: AuthProvider['signUp'];
  signIn: AuthProvider['signIn'];
  signOut: () => Promise<void>;
  resetPasswordRequest: AuthProvider['resetPasswordRequest'];
  updatePassword: AuthProvider['updatePassword'];
  /** Ask the server again whose session this is (a password reset ends them). */
  refreshSession: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

/** The waits between session checks that failed; the last one repeats. */
const SESSION_RETRY_MS = [1_000, 2_000, 4_000, 8_000, 15_000];
/** This many failures in a row, and the screen says the server cannot be reached. */
const UNREACHABLE_AFTER = 4;

// Default to the first-party backend — can be swapped via props
export function AuthContextProvider({
  children,
  provider = selfHostedAuthProvider,
}: {
  children: React.ReactNode;
  provider?: AuthProvider;
}) {
  const [session, setSession] = useState<AuthSession | null>(null);
  const [sessionEnded, setSessionEnded] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [sessionUnreachable, setSessionUnreachable] = useState(false);
  const retryNow = useRef<() => void>(() => {});
  const askAgain = useRef<() => Promise<void>>(async () => {});

  // Whose panel this tab shows, told at every change of the session.
  const shown = useRef<string | null>(null);
  const show = useCallback((s: AuthSession | null) => {
    const before = shown.current;
    shown.current = s?.user.id ?? null;
    if (s) {
      // A tab that asks once more for the person it shows leaves the mark of a
      // sign-out on its way in another tab.
      if (s.user.id !== before) clearSignedOut();
      setSessionEnded(false);
    } else if (before) {
      setSessionEnded(!signedOutByHand(before));
    }
    setSession(s);
  }, []);

  // Signed out is what the server answers, never a check that failed: that
  // one is asked again, while the page the person opened waits. A refresh
  // that fails waits the same way, and only the last check's answer counts.
  useEffect(() => {
    let settled = false;
    let latest = 0;
    let failures = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const settle = (s: AuthSession | null) => {
      settled = true;
      clearTimeout(timer);
      show(s);
      setIsLoading(false);
      setSessionUnreachable(false);
    };
    const check = (): Promise<void> => {
      clearTimeout(timer);
      const mine = ++latest;
      return provider.getSession().then(
        (s) => { if (!settled && mine === latest) settle(s); },
        () => {
          if (settled || mine !== latest) return;
          setIsLoading(true);
          failures += 1;
          if (failures >= UNREACHABLE_AFTER) setSessionUnreachable(true);
          timer = setTimeout(check, SESSION_RETRY_MS[Math.min(failures, SESSION_RETRY_MS.length) - 1]);
        },
      );
    };
    retryNow.current = () => { if (!settled) void check(); };
    askAgain.current = () => {
      settled = false;
      failures = 0;
      return check();
    };

    const unsubscribe = provider.onAuthStateChange(settle);
    void check();

    return () => {
      settled = true;
      clearTimeout(timer);
      askAgain.current = async () => {};
      unsubscribe();
    };
  }, [provider, show]);

  const retrySession = useCallback(() => retryNow.current(), []);
  const refreshSession = useCallback(() => askAgain.current(), []);

  const handleGone = useCallback(() => show(null), [show]);
  useSessionAcrossTabs({ provider, userId: session?.user.id ?? null, isLoading, onSignedOut: handleGone });

  const signOutNow = useCallback(async () => {
    // Native only: retire THIS device's push token first, while the session
    // is still valid, so a signed-out phone stops receiving notifications.
    await unregisterNativePush();
    await runBeforeSignOut();
    // Every tab learns that this end is the person's own (signedOutByHand.ts).
    if (shown.current) markSignedOut(shown.current);

    // Only clear local session state when the provider actually confirms
    // the server-side session is gone — otherwise a real gs_session cookie
    // could remain valid while the UI falsely shows the user as signed
    // out (see src/providers/selfHosted/auth.ts's signOut() for why a
    // non-2xx response or a network failure is never treated as success).
    const { error } = await provider.signOut();
    if (error) {
      clearSignedOut();
      toast.error(readableError(error));
      return;
    }
    // Mailbox copies kept on this device belong to the signed-in user only.
    void clearEmailCache(null);
    clearComposerDrafts();
    show(null);
  }, [provider, show]);
  // By hand only: a session that ended, or was ended in another tab, never asks.
  const handleSignOut = useCallback(
    () => new Promise<void>((done) => { askFirst(() => { void signOutNow().finally(done); }); }),
    [signOutNow],
  );

  return (
    <AuthContext.Provider
      value={{
        user: session?.user ?? null,
        session,
        isLoading,
        sessionUnreachable,
        sessionEnded,
        retrySession,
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
      user: null, session: null, isLoading: true, sessionUnreachable: false, sessionEnded: false, retrySession: () => {},
      signUp: noop, signIn: noop, signOut: async () => {},
      resetPasswordRequest: noop, updatePassword: noop, refreshSession: async () => {},
    } as unknown as AuthContextValue;
  }
  return ctx;
}
