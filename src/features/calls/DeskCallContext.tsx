/**
 * The call answered at the call center's Live Desk, kept above the routes.
 *
 * The desk draws the call's console in its middle column; on every other
 * page (and in another workspace) the same console goes on in a small window
 * at the corner. It is ONE console all along: it lives in an element of its
 * own (`stage`) that is moved between the two places, so nothing the operator
 * opens or clicks takes them out of the room. The call leaves here only when
 * the console says it is over.
 *
 * One call at a time: another caller is answered once this one is over.
 *
 * The console comes with the call (`Console`), from the desk's own chunk: the
 * panel's start does not load it.
 */
import {
  createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState,
  type ComponentType, type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { Headphones, Maximize2, Minimize2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { useTranslation } from '@/i18n';
import type { OperatorConnectInfo } from '@/components/call-center/OperatorMediaConsole';

export interface DeskCall {
  workspaceId: string;
  /** The workspace's address: the way back to its Live Desk. */
  slug: string;
  callId: string;
  callType: string;
  visitorName: string | null;
  token: string;
  connect: OperatorConnectInfo;
}

export interface DeskCallConsoleProps {
  call: DeskCall;
  /** A fresh token for the same call (the console's Reconnect). */
  onToken: (token: string, connect: OperatorConnectInfo) => void;
  onOver: () => void;
}

interface DeskCallValue {
  call: DeskCall | null;
  /** The call that ended at the desk and waits for its notes. */
  wrapUpCallId: string | null;
  start: (call: DeskCall, Console: ComponentType<DeskCallConsoleProps>) => void;
  closeWrapUp: () => void;
  /** Shows the console in `place` until the returned function runs. */
  dock: (place: HTMLElement) => () => void;
}

const DeskCallContext = createContext<DeskCallValue>({
  call: null,
  wrapUpCallId: null,
  start: () => { throw new Error('useDeskCall must be used within <DeskCallProvider>'); },
  closeWrapUp: () => undefined,
  dock: () => () => undefined,
});

// eslint-disable-next-line react-refresh/only-export-components
export function useDeskCall(): DeskCallValue {
  return useContext(DeskCallContext);
}

/** Where the Live Desk shows the console. */
export function DeskCallSlot({ className }: { className?: string }) {
  const { dock } = useDeskCall();
  const ref = useRef<HTMLDivElement | null>(null);
  // A layout effect: its cleanup runs before the page's elements are taken
  // out of the document, so the console is moved and never removed (a
  // removed audio or video element stops).
  useLayoutEffect(() => dock(ref.current!), [dock]);
  return <div ref={ref} className={className} data-desk-call="docked" />;
}

export function DeskCallProvider({ children }: { children: ReactNode }) {
  const [active, setActive] = useState<{ call: DeskCall; Console: ComponentType<DeskCallConsoleProps> } | null>(null);
  const [wrapUpCallId, setWrapUpCallId] = useState<string | null>(null);
  const [docked, setDocked] = useState(false);
  const [stage] = useState(() => document.createElement('div'));
  const placeRef = useRef<HTMLElement | null>(null);
  const windowRef = useRef<HTMLElement | null>(null);

  const dock = useCallback((place: HTMLElement) => {
    placeRef.current = place;
    place.appendChild(stage);
    setDocked(true);
    return () => {
      if (placeRef.current !== place) return;
      placeRef.current = null;
      windowRef.current?.appendChild(stage);
      setDocked(false);
    };
  }, [stage]);
  const setWindow = useCallback((el: HTMLElement | null) => {
    windowRef.current = el;
    if (el && !placeRef.current) el.appendChild(stage);
  }, [stage]);

  const start = useCallback<DeskCallValue['start']>((call, Console) => {
    setWrapUpCallId(null);
    // Never over a call that is on.
    setActive((cur) => cur ?? { call, Console });
  }, []);
  const closeWrapUp = useCallback(() => setWrapUpCallId(null), []);

  const callId = active?.call.callId ?? null;
  const onToken = useCallback<DeskCallConsoleProps['onToken']>((token, connect) => {
    setActive((cur) => cur && { ...cur, call: { ...cur.call, token, connect } });
  }, []);
  const onOver = useCallback(() => {
    setActive(null);
    // Its notes are asked for at the desk, not on another page.
    if (placeRef.current) setWrapUpCallId(callId);
  }, [callId]);

  // Closing or reloading the page would leave the visitor alone in the call:
  // the browser asks first.
  useEffect(() => {
    if (!callId) return;
    const ask = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', ask);
    return () => window.removeEventListener('beforeunload', ask);
  }, [callId]);

  const call = active?.call ?? null;
  const value = useMemo<DeskCallValue>(
    () => ({ call, wrapUpCallId, start, closeWrapUp, dock }),
    [call, wrapUpCallId, start, closeWrapUp, dock],
  );

  return (
    <DeskCallContext.Provider value={value}>
      {children}
      {active && (
        <>
          <DeskCallWindow call={active.call} hidden={docked} bodyRef={setWindow} />
          {createPortal(<active.Console key={callId} call={active.call} onToken={onToken} onOver={onOver} />, stage)}
        </>
      )}
    </DeskCallContext.Provider>
  );
}

/** The console away from the desk. Above the page, under every dialog. */
function DeskCallWindow({ call, hidden, bodyRef }: {
  call: DeskCall;
  hidden: boolean;
  bodyRef: (el: HTMLElement | null) => void;
}) {
  const { t } = useTranslation();
  const [small, setSmall] = useState(false);
  const title = t('callCenter.desk.onCallWith', { name: call.visitorName || t('callCenter.common.anonymousVisitor') });
  const back = t('callCenter.desk.backToDesk');
  const size = small ? t('inbox.callSurface.expandAria') : t('inbox.callSurface.minimizeAria');
  return (
    <section
      hidden={hidden}
      aria-label={title}
      data-call-surface=""
      data-desk-call="window"
      className={cn(
        // Clear of the phone's navigation, of a minimized chat call and of a colleague's ring at the top.
        'fixed bottom-24 end-4 z-[45] max-h-[60dvh] w-[min(92vw,380px)] flex-col overflow-hidden rounded-xl border border-border bg-card text-card-foreground shadow-elevated ring-1 ring-foreground/10',
        hidden ? 'hidden' : 'flex',
      )}
    >
      <div className="flex shrink-0 items-center gap-1 py-1.5 pe-1.5 ps-3">
        <span className="me-1 h-2 w-2 shrink-0 animate-pulse rounded-full bg-success" aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate text-xs font-semibold">{title}</span>
        <Button asChild size="icon" variant="ghost" className="h-8 w-8 shrink-0">
          <Link to={`/${call.slug}/call-center/queue`} aria-label={back} title={back}>
            <Headphones className="h-4 w-4" />
          </Link>
        </Button>
        <Button size="icon" variant="ghost" className="h-8 w-8 shrink-0" onClick={() => setSmall((v) => !v)} aria-label={size} title={size}>
          {small ? <Maximize2 className="h-4 w-4" /> : <Minimize2 className="h-4 w-4" />}
        </Button>
      </div>
      {/* Made small it is only out of sight: the call goes on in it. */}
      <div ref={bodyRef} className={cn('min-h-0 overflow-y-auto', small && 'hidden')} />
    </section>
  );
}
