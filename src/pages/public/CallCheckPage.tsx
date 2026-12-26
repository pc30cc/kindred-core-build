import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { CheckCircle2, Loader2, XCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useTranslation } from '@/i18n';
import { WATCH_SECONDS, callCheckPost, checkRoute, makeTestMedia, type CheckRoute, type RouteResult } from '@/lib/callCheck';
import { callCheckCopy, type CheckNetwork } from './callCheckCopy';

const NETWORKS: CheckNetwork[] = ['mci', 'irancell', 'rightel', 'wifi', 'other'];

/** Opened from a link the Super Admin makes; it has no menu entry and needs no account. */
export default function CallCheckPage() {
  const [params] = useSearchParams();
  const link = params.get('t') ?? '';
  const { locale, dir } = useTranslation();
  const copy = callCheckCopy(locale);
  const [routes, setRoutes] = useState<CheckRoute[] | null>(null);
  const [problem, setProblem] = useState<'expired' | 'unavailable' | null>(null);
  const [network, setNetwork] = useState<CheckNetwork | null>(null);
  const [current, setCurrent] = useState<{ route: CheckRoute; seconds: number } | null>(null);
  const [results, setResults] = useState<RouteResult[]>([]);
  const [sent, setSent] = useState<boolean | null>(null);

  useEffect(() => {
    let gone = false;
    callCheckPost<{ routes: CheckRoute[] }>('routes', { t: link })
      .then((r) => { if (!gone) setRoutes(r.routes); })
      .catch((e: Error) => { if (!gone) setProblem(e.message === 'link_expired' ? 'expired' : 'unavailable'); });
    return () => { gone = true; };
  }, [link]);

  async function run() {
    if (!routes || !network || current) return;
    setResults([]);
    setSent(null);
    setCurrent({ route: routes[0], seconds: 0 });
    const media = makeTestMedia();
    // A phone that dims its screen pauses the page in the middle of a route.
    const lock = await navigator.wakeLock?.request('screen').catch(() => null);
    const found: RouteResult[] = [];
    try {
      for (const route of routes) {
        setCurrent({ route, seconds: 0 });
        found.push(await checkRoute(link, route, media, (seconds) => setCurrent({ route, seconds })));
        setResults([...found]);
      }
    } finally {
      media.stop();
      void lock?.release().catch(() => undefined);
      setCurrent(null);
    }
    setSent(await callCheckPost('report', { t: link, network, results: found }).then(() => true, () => false));
  }

  return (
    <main dir={dir} className="mx-auto min-h-screen w-full max-w-md space-y-6 px-4 py-10">
      <header className="space-y-2">
        <h1 className="text-2xl font-semibold">{copy.title}</h1>
        {!problem && <p className="text-sm leading-7 text-muted-foreground">{copy.intro}</p>}
      </header>
      {problem && <p role="alert" className="text-sm text-destructive">{copy[problem]}</p>}
      {!problem && !routes && <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />}
      {!problem && routes && (
        <>
          <fieldset className="space-y-2" disabled={current !== null}>
            <legend className="text-sm font-medium">{copy.network}</legend>
            <div className="flex flex-wrap gap-2">
              {NETWORKS.map((n) => (
                <Button key={n} type="button" variant={network === n ? 'default' : 'outline'} aria-pressed={network === n} onClick={() => setNetwork(n)}>
                  {copy.networks[n]}
                </Button>
              ))}
            </div>
          </fieldset>
          <Button type="button" className="w-full" disabled={!network || current !== null} onClick={() => void run()}>
            {results.length > 0 && !current ? copy.again : copy.start}
          </Button>
          {(current || results.length > 0) && (
            <ul className="divide-y rounded-lg border">
              {routes.map((route) => {
                const result = results.find((r) => r.route === route);
                const active = current?.route === route && !result;
                return (
                  <li key={route} className="flex items-center justify-between gap-3 p-3 text-sm">
                    <span>{copy.routes[route]}</span>
                    <span className="flex items-center gap-1.5 text-muted-foreground">
                      {result && (result.ok
                        ? <><CheckCircle2 className="h-4 w-4 text-success" />{copy.worked}</>
                        : <><XCircle className="h-4 w-4 text-destructive" />{copy.failed}</>)}
                      {active && (
                        <>
                          <Loader2 className="h-4 w-4 animate-spin" />
                          {current.seconds > 0 ? `${copy.measuring} (${Math.min(100, Math.round((current.seconds / WATCH_SECONDS) * 100))}%)` : copy.connecting}
                        </>
                      )}
                      {!result && !active && copy.waiting}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
          <p role="status" className="text-sm">
            {current ? copy.running : sent === true ? copy.done : sent === false ? copy.notSent : null}
          </p>
        </>
      )}
    </main>
  );
}
