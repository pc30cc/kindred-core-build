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
 * After a reload the call is offered again on every page (ReturnToDeskCall).
 *
 * The console comes with the call (`Console`), from the desk's own chunk: the
 * panel's start does not load it, nor the way back to a call.
 */
import {
  createContext, lazy, Suspense, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState,
  type ComponentType, type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { Headphones, Maximize2, Minimize2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { useTranslation } from '@/i18n';
import { callLayer } from '@/features/calls/callLayer';
import type { OperatorConnectInfo } from '@/components/call-center/OperatorMediaConsole';
import { dropNoteDrafts, noteDraftOf } from '@/features/calls/callNoteDrafts';
import { forgetLeftDeskCall, holdDeskCall, keepLeftDeskCall, leftDeskCall, onLeftDeskCall } from '@/features/calls/deskCallMemory';

const ReturnToDeskCall = lazy(() => import('@/features/calls/ReturnToDeskCall'));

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
  /** The console is done; `goesOn`: the operator has the call open somewhere else. */
  onOver: (goesOn: boolean) => void;
  /** The console asks something of the operator (join again, end again). */
  onAttention: () => void;
}

export type DeskCallStart = (call: DeskCall, Console: ComponentType<DeskCallConsoleProps>) => void;

interface DeskCallValue {
  call: DeskCall | null;
  /** The call that ended and waits for its notes at its workspace's desk. */
  wrapUp: { workspaceId: string; callId: string } | null;
  start: DeskCallStart;
  closeWrapUp: () => void;
  /** The desk is left: its wrap-up closes too, unless a note in it is not saved. */
  leaveWrapUp: () => void;
  /** Shows the console in `place` until the returned function runs. */
  dock: (place: HTMLElement) => () => void;
}

const DeskCallContext = createContext<DeskCallValue>({
  call: null,
  wrapUp: null,
  start: () => { throw new Error('useDeskCall must be used within <DeskCallProvider>'); },
  closeWrapUp: () => undefined,
  leaveWrapUp: () => undefined,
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
  useLayoutEffect(() => {
    const undock = dock(ref.current!);
    // On a narrow screen its place may be out of view, above or below.
    ref.current!.scrollIntoView?.({ block: 'nearest' });
    return undock;
  }, [dock]);
  return <div ref={ref} className={className} data-desk-call="docked" />;
}

export function DeskCallProvider({ children }: { children: ReactNode }) {
  const [active, setActive] = useState<{ call: DeskCall; Console: ComponentType<DeskCallConsoleProps> } | null>(null);
  const [wrapUp, setWrapUp] = useState<DeskCallValue['wrapUp']>(null);
  /** The window shows its title bar only. */
  const [small, setSmall] = useState(false);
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

  /** The call this browser was in when the page was opened, or is in in another tab. */
  const [left, setLeft] = useState(leftDeskCall);
  useEffect(() => onLeftDeskCall(() => setLeft(leftDeskCall())), []);

  const start = useCallback<DeskCallValue['start']>((call, Console) => {
    setWrapUp(null);
    setSmall(false);
    setLeft(null);
    // Never over a call that is on.
    setActive((cur) => cur ?? { call, Console });
  }, []);
  const closeWrapUp = useCallback(() => setWrapUp(null), []);
  const leaveWrapUp = useCallback(() => setWrapUp((cur) => (cur && noteDraftOf(cur.callId).trim() ? cur : null)), []);
  const onAttention = useCallback(() => setSmall(false), []);
  // Signed out.
  useEffect(() => dropNoteDrafts, []);

  const callId = active?.call.callId ?? null;
  const callWorkspaceId = active?.call.workspaceId ?? null;
  const onToken = useCallback<DeskCallConsoleProps['onToken']>((token, connect) => {
    setActive((cur) => cur && { ...cur, call: { ...cur.call, token, connect } });
  }, []);
  const slug = active?.call.slug ?? '';
  useEffect(() => {
    if (!callId || !callWorkspaceId) return;
    keepLeftDeskCall({ workspaceId: callWorkspaceId, slug, callId });
    return holdDeskCall(callId);
  }, [callId, callWorkspaceId, slug]);
  const putAway = useCallback(() => {
    if (left) forgetLeftDeskCall(left.callId);
    setLeft(null);
  }, [left]);
  const onOver = useCallback((goesOn: boolean) => {
    setActive(null);
    if (callId && !goesOn) forgetLeftDeskCall(callId);
    // Its notes are asked for at the desk, not on another page, and once it
    // is over; a note left unsaved waits there.
    if (callId && callWorkspaceId && ((placeRef.current && !goesOn) || noteDraftOf(callId).trim())) {
      setWrapUp({ workspaceId: callWorkspaceId, callId });
    }
  }, [callId, callWorkspaceId]);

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
    () => ({ call, wrapUp, start, closeWrapUp, leaveWrapUp, dock }),
    [call, wrapUp, start, closeWrapUp, leaveWrapUp, dock],
  );

  return (
    <DeskCallContext.Provider value={value}>
      {children}
      {left && !active && (
        <Suspense fallback={null}>
          <ReturnToDeskCall key={left.callId} left={left} start={start} onDone={putAway} />
        </Suspense>
      )}
      {active && (
        <>
          <DeskCallWindow call={active.call} hidden={docked} small={small} onSize={setSmall} bodyRef={setWindow} />
          {createPortal(<active.Console key={callId} call={active.call} onToken={onToken} onOver={onOver} onAttention={onAttention} />, stage)}
        </>
      )}
    </DeskCallContext.Provider>
  );
}

/** The console away from the desk. Above the page and its dialogs (callLayer). */
function DeskCallWindow({ call, hidden, small, onSize, bodyRef }: {
  call: DeskCall;
  hidden: boolean;
  small: boolean;
  onSize: (small: boolean) => void;
  bodyRef: (el: HTMLElement | null) => void;
}) {
  const { t } = useTranslation();
  const title = t('callCenter.desk.onCallWith', { name: call.visitorName || t('callCenter.common.anonymousVisitor') });
  const back = t('callCenter.desk.backToDesk');
  const size = small ? t('inbox.callSurface.expandAria') : t('inbox.callSurface.minimizeAria');
  return createPortal(
    <section
      hidden={hidden}
      aria-label={title}
      data-call-surface=""
      data-desk-call="window"
      className={cn(
        // Clear of the phone's navigation, of a minimized chat call and of a colleague's ring at the top.
        'fixed bottom-24 end-4 z-10 max-h-[60dvh] w-[min(92vw,380px)] flex-col overflow-hidden rounded-xl border border-border bg-card text-card-foreground shadow-elevated ring-1 ring-foreground/10',
        // Made small on a phone it lies over the app's header: the foot of the page is where a reply is written.
        small && 'max-md:bottom-auto max-md:top-[calc(0.5rem+env(safe-area-inset-top))]',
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
        <Button size="icon" variant="ghost" className="h-8 w-8 shrink-0" onClick={() => onSize(!small)} aria-label={size} title={size}>
          {small ? <Maximize2 className="h-4 w-4" /> : <Minimize2 className="h-4 w-4" />}
        </Button>
      </div>
      {/* Made small it is only out of sight: the call goes on in it. */}
      <div ref={bodyRef} className={cn('min-h-0 overflow-y-auto', small && 'hidden')} />
    </section>,
    callLayer(),
  );
}
