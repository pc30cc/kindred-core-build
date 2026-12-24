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
import { PluginApiError, pluginsApi, waitForOperation, type ConsentProvider } from '@/lib/plugins-api';

const PROVIDERS: readonly ConsentProvider[] = ['gmail', 'yahoo', 'x'];

export interface ConsentOutcome {
  provider: ConsentProvider;
  /** null when it is connected; else what to give usePluginErrors. */
  error: unknown;
}

type Returning = { provider: ConsentProvider; state: string; code: string } | { provider: ConsentProvider; reason: string };

function returningOf(params: URLSearchParams): Returning | null {
  const finishing = PROVIDERS.find((provider) => params.get('mail_oauth') === provider);
  if (finishing) return { provider: finishing, state: params.get('state') ?? '', code: params.get('code') ?? '' };
  const refused = PROVIDERS.find((provider) => params.get(provider) === 'error');
  return refused ? { provider: refused, reason: params.get('reason') ?? 'missing_params' } : null;
}

async function finish(provider: ConsentProvider, state: string, code: string): Promise<void> {
  if (!state || !code) throw new PluginApiError('missing_params', 400);
  const result = await pluginsApi.completeConsent(provider, state, code);
  if (!('pending' in result)) return;
  const operation = await waitForOperation(result.workspace_id, result.operationId);
  if (operation.status !== 'succeeded') throw new PluginApiError(operation.errorCode ?? 'worker_pending', 0);
}

/**
 * Reports the outcome once, and answers which provider is being connected
 * right now (null when none). Nothing happens on a page nobody came back to.
 */
export function useConsentReturn(onOutcome: (outcome: ConsentOutcome) => void): ConsentProvider | null {
  const [params, setParams] = useSearchParams();
  const [finishing, setFinishing] = useState<ConsentProvider | null>(null);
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
      report.current({ provider, error: returning.reason });
      return;
    }
    setFinishing(provider);
    void finish(provider, returning.state, returning.code)
      .then(() => report.current({ provider, error: null }), (error: unknown) => report.current({ provider, error }))
      .finally(() => setFinishing(null));
  }, [params, setParams]);

  return finishing;
}
