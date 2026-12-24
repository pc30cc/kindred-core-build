/**
 * Finishes a provider's consent on the page it comes back to.
 *
 * Google, Yahoo and X send the browser back to one fixed address on our API,
 * which hands the code on to the panel (`?mail_oauth=<provider>&state&code`).
 * The connect is finished here, with the signed-in member's own session: the
 * server refuses anyone but the member who started it. A consent that was
 * refused comes back as `?<provider>=error&reason=<code>`.
 *
 * The parameters leave the address bar before anything is sent, so a reload
 * never repeats a used code.
 */
import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { PluginApiError, pluginsApi, type ConsentProvider } from '@/lib/plugins-api';

const PROVIDERS: readonly ConsentProvider[] = ['gmail', 'yahoo', 'x'];

export interface ConsentOutcome {
  provider: ConsentProvider;
  /** What to give usePluginErrors; null when nothing went wrong. */
  error: unknown;
  /**
   * Not connected yet: the channels service is still at it. The connection
   * section follows it from the status on, and says how it ended
   * (messaging/useBotConnect.ts).
   */
  pending: boolean;
}

type Returning = { provider: ConsentProvider; state: string; code: string } | { provider: ConsentProvider; reason: string };

function returningOf(params: URLSearchParams): Returning | null {
  const finishing = PROVIDERS.find((provider) => params.get('mail_oauth') === provider);
  if (finishing) return { provider: finishing, state: params.get('state') ?? '', code: params.get('code') ?? '' };
  const refused = PROVIDERS.find((provider) => params.get(provider) === 'error');
  return refused ? { provider: refused, reason: params.get('reason') ?? 'missing_params' } : null;
}

async function finish(provider: ConsentProvider, state: string, code: string): Promise<ConsentOutcome> {
  try {
    if (!state || !code) throw new PluginApiError('missing_params', 400);
    const result = await pluginsApi.completeConsent(provider, state, code);
    return { provider, error: null, pending: 'pending' in result };
  } catch (error) {
    return { provider, error, pending: false };
  }
}

/**
 * Reports the outcome once, and answers which provider is being connected
 * right now (null when none). It says so until `onOutcome` is through, so a
 * page that reads its state again there shows nothing half-way. Nothing
 * happens on a page nobody came back to.
 */
export function useConsentReturn(onOutcome: (outcome: ConsentOutcome) => void | Promise<void>): ConsentProvider | null {
  const [params, setParams] = useSearchParams();
  const [working, setWorking] = useState<ConsentProvider | null>(null);
  const report = useRef(onOutcome);
  const handled = useRef<string | null>(null);

  useEffect(() => {
    report.current = onOutcome;
  }, [onOutcome]);

  useEffect(() => {
    const returning = returningOf(params);
    if (!returning) return;
    const key = JSON.stringify(returning);
    if (handled.current === key) return;
    handled.current = key;

    const { provider } = returning;
    const next = new URLSearchParams(params);
    for (const name of ['mail_oauth', 'state', 'code', 'reason', provider]) next.delete(name);
    setParams(next, { replace: true });

    if ('reason' in returning) {
      void report.current({ provider, error: returning.reason, pending: false });
      return;
    }
    setWorking(provider);
    void finish(provider, returning.state, returning.code)
      .then((outcome) => report.current(outcome))
      .finally(() => setWorking(null));
  }, [params, setParams]);

  // From the first paint on, before the effect has run: nothing may look ready to be pressed then.
  const arriving = returningOf(params);
  return working ?? (arriving && 'code' in arriving ? arriving.provider : null);
}
