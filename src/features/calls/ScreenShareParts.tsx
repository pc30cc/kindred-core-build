/**
 * What both call consoles draw of a screen in the call (useScreenShare,
 * docs/visitor-widget/P7.md §9):
 *  - ScreenShareControls: show one's own, ask for the visitor's, and beside
 *    them what others will see, what came of it, and why a button may not be
 *    pressed now;
 *  - SharedScreen: the screen somebody else shows, whole and as it is;
 *  - OwnScreen: the window or tab this side is showing;
 *  - ScreenShareLiveBar: over every page and every window, for as long as this
 *    side is showing its own, with the button that ends it.
 *
 * A shared screen never wears the camera's classes or attributes: those are
 * mirrored and cut to the stage (src/index.css, videoOrientation.ts).
 */
import { useId, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { Loader2, Maximize2, Monitor, MonitorDown, MonitorUp, MonitorX } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useTranslation, type TranslationKey } from '@/i18n';
import { cn } from '@/lib/utils';
import { callLayer } from './callLayer';
import type { ShareReason } from './screenShareSession';
import type { ScreenShare } from './useScreenShare';

function useWords() {
  const { t } = useTranslation();
  return (key: string) => t(`callShare.${key}` as TranslationKey);
}

/** Where the controls stand: the floating window, the chat's card, or the call center's labelled toolbar. */
type Look = 'window' | 'card' | 'toolbar';
const LOOKS: Record<Look, { button: string; icon: string; lines: string }> = {
  window: {
    button: 'h-12 w-12 rounded-full border-call-stage-foreground/20 bg-card/75 p-0 text-foreground shadow-elevated backdrop-blur-xl hover:bg-card',
    icon: 'h-5 w-5',
    // Over whatever picture is behind them.
    lines: 'order-first text-[11px] text-call-stage-foreground/90 [text-shadow:0_1px_3px_rgb(0_0_0/0.9)]',
  },
  card: { button: 'h-8 w-8 rounded-full p-0', icon: 'h-3.5 w-3.5', lines: 'order-last text-[10px] text-muted-foreground' },
  toolbar: { button: '', icon: 'h-4 w-4', lines: 'order-last text-[11px] text-call-stage-foreground/70' },
};
const NOT_NOW = 'cursor-not-allowed opacity-50';

/**
 * Its place is a row that wraps (`flex-wrap`): the lines take one of their
 * own. A button that may not be used now can still be reached and pressed, so
 * that its reason is heard and the server is asked again.
 */
export function ScreenShareControls({ share, look }: { share: ScreenShare; look: Look }) {
  const w = useWords();
  const id = useId();
  const { button, icon, lines } = LOOKS[look];
  const worded = look === 'toolbar';
  const { on, mine, refused } = share;
  // A browser without a picker has no button, and so no reason to give for it.
  const canShow = on && share.why !== 'browser';
  const canAsk = on && mine === 'off' && !share.theirs;
  const why = canShow ? share.why : null;
  const whyNotAsk = canAsk ? share.whyNotAsk : null;

  const said =
    refused ? w(refused === 'not_in_call' || refused === 'provider_error' ? `errors.${refused}` : `why.${refused}`)
    : share.note ? w(share.note)
    : mine === 'starting' ? w('starting')
    : share.asking !== 'no' ? w(share.asking)
    : null;
  /** What `said` tells already: the server's own no, and that they have just asked. */
  const isSaid = (code: ShareReason) => code === refused || code === 'asked_already';
  const reasons = [...new Set([why, whyNotAsk])].filter((code): code is ShareReason => code !== null && !isSaid(code));
  const reasonOf = (code: ShareReason | null) => (code ? `${id}-${isSaid(code) ? 'said' : code}` : undefined);
  /** The screen that is in the way is there to see, with its name and its own button: a line for it would only push it off a small window. */
  const isSeen = (code: ShareReason | null) => code === 'screen_share_busy' && share.theirs !== null;

  if (!on && !said) return null;
  return (
    <>
      {canShow && (mine === 'off' ? (
        <Button
          type="button" size="sm" variant={worded ? 'secondary' : 'outline'} data-screen-share-start=""
          className={cn(button, !share.canStart && NOT_NOW)}
          aria-disabled={!share.canStart || undefined} aria-describedby={reasonOf(why)}
          aria-label={worded ? undefined : w('start')} title={w(isSeen(why) ? `why.${why}` : 'start')}
          onClick={(e) => { e.preventDefault(); e.stopPropagation(); share.start(); }}
        >
          <MonitorUp className={icon} aria-hidden="true" />
          {worded && <span className="ms-1.5">{w('startShort')}</span>}
        </Button>
      ) : (
        <Button
          type="button" size="sm" variant={worded ? 'destructive' : 'outline'} data-screen-share-stop=""
          className={cn(button, !worded && 'border-destructive/40 bg-destructive/15 text-destructive hover:bg-destructive/25 hover:text-destructive')}
          aria-label={worded ? undefined : w('stop')} title={w('stop')}
          onClick={(e) => { e.preventDefault(); e.stopPropagation(); share.stop(); }}
        >
          {mine === 'starting' ? <Loader2 className={cn(icon, 'animate-spin')} aria-hidden="true" /> : <MonitorX className={icon} aria-hidden="true" />}
          {worded && <span className="ms-1.5">{w('stop')}</span>}
        </Button>
      ))}
      {canAsk && (
        <Button
          type="button" size="sm" variant={worded ? 'secondary' : 'outline'} data-screen-share-ask=""
          className={cn(button, whyNotAsk && NOT_NOW)}
          aria-disabled={!!whyNotAsk || undefined} aria-describedby={reasonOf(whyNotAsk)}
          aria-label={worded ? undefined : w('ask')} title={w(whyNotAsk === 'asked_already' ? `why.${whyNotAsk}` : 'ask')}
          onClick={(e) => { e.preventDefault(); e.stopPropagation(); share.ask(); }}
        >
          {share.asking === 'waiting' ? <Loader2 className={cn(icon, 'animate-spin')} aria-hidden="true" /> : <MonitorDown className={icon} aria-hidden="true" />}
          {worded && <span className="ms-1.5">{w('askShort')}</span>}
        </Button>
      )}
      <div className={cn('basis-full space-y-0.5 px-2 text-center [&>p]:mx-auto [&>p]:max-w-md', lines, 'leading-snug')}>
        {/* In the page before it says anything, so that it is heard when it does. That the screen is shown is there to see in the live bar. */}
        <p id={`${id}-said`} role="status" data-screen-share-said="" className={cn('font-medium', !said && 'sr-only')}>{said ?? (mine === 'live' ? w('live') : null)}</p>
        {reasons.map((code) => <p key={code} id={`${id}-${code}`} data-screen-share-reason={code} className={cn(isSeen(code) && 'sr-only')}>{w(`why.${code}`)}</p>)}
        {!said && share.canStart && <p data-screen-share-warn="">{w('warn')}</p>}
      </div>
    </>
  );
}

/** The part of a LiveKit track this needs. */
interface Shown { attach(el: HTMLMediaElement): unknown; detach(el: HTMLMediaElement): unknown }

function ScreenPicture({ track, label, className, picture }: {
  track: Shown; label: string; className?: string; picture: RefObject<HTMLVideoElement>;
}) {
  useLayoutEffect(() => {
    const el = picture.current;
    if (!el) return;
    track.attach(el);
    return () => { track.detach(el); };
  }, [track, picture]);
  return <video ref={picture} muted playsInline autoPlay aria-label={label} className={cn('w-full bg-black object-contain', className)} />;
}

/** Safari's own names: an iPhone fills its screen with a video only. */
type Fillable = HTMLVideoElement & { webkitRequestFullscreen?: () => void; webkitEnterFullscreen?: () => void };
const canFill = () => typeof HTMLVideoElement !== 'undefined'
  && ['requestFullscreen', 'webkitRequestFullscreen', 'webkitEnterFullscreen'].some((name) => name in HTMLVideoElement.prototype);
function fill(el: Fillable | null): void {
  if (!el) return;
  if (el.requestFullscreen) void el.requestFullscreen().catch(() => { /* the browser would not */ });
  else if (el.webkitRequestFullscreen) el.webkitRequestFullscreen();
  else el.webkitEnterFullscreen?.();
}

/** The screen the visitor shows, or a colleague in the call. `tall`: it fills the place it is given; else it is as wide as a screen. */
export function SharedScreen({ share, tall = false, className }: { share: ScreenShare; tall?: boolean; className?: string }) {
  const w = useWords();
  const picture = useRef<HTMLVideoElement>(null);
  const [fills] = useState(canFill);
  if (!share.theirs) return null;
  const theVisitors = share.theirsOf === 'visitor';
  const label = w(theVisitors ? 'viewing' : 'viewingTeam');
  const small = 'h-7 w-7 shrink-0 rounded-full p-0 text-call-stage-foreground hover:bg-call-stage-foreground/15 hover:text-call-stage-foreground';
  return (
    <section
      aria-label={label} data-screen-share-view={share.theirsOf ?? ''}
      className={cn('flex min-w-0 flex-col overflow-hidden rounded-lg border border-call-stage-foreground/20 bg-call-stage text-call-stage-foreground', className)}
    >
      <div className="flex items-center gap-1.5 py-1 pe-1.5 ps-2.5 text-[11px] font-medium">
        <Monitor className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate">{label}</span>
        {fills && (
          <Button type="button" size="sm" variant="ghost" className={small} data-screen-share-full="" aria-label={w('full')} title={w('full')} onClick={() => fill(picture.current)}>
            <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
          </Button>
        )}
        {theVisitors && (
          <Button
            type="button" size="sm" variant="ghost" className={small} data-screen-share-end="" disabled={share.ending}
            aria-label={w('end')} title={w('end')} onClick={(e) => { e.preventDefault(); e.stopPropagation(); share.end(); }}
          >
            {share.ending ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <MonitorX className="h-3.5 w-3.5" aria-hidden="true" />}
          </Button>
        )}
      </div>
      <ScreenPicture track={share.theirs} label={label} picture={picture} className={tall ? 'min-h-0 flex-1' : 'aspect-video'} />
    </section>
  );
}

/** What this side is showing, small. Nothing for a whole screen: it would show itself. */
export function OwnScreen({ share, className }: { share: ScreenShare; className?: string }) {
  const w = useWords();
  const picture = useRef<HTMLVideoElement>(null);
  if (!share.preview) return null;
  return (
    <section
      aria-label={w('preview')} data-screen-share-preview=""
      className={cn('overflow-hidden rounded-lg border border-call-stage-foreground/20 bg-call-stage text-call-stage-foreground', className)}
    >
      <ScreenPicture track={share.preview} label={w('preview')} picture={picture} className="aspect-video" />
      <p className="px-1.5 py-1 text-center text-[10px] font-medium leading-tight">{w('preview')}</p>
    </section>
  );
}

export function ScreenShareLiveBar({ share }: { share: ScreenShare }) {
  const w = useWords();
  if (share.mine !== 'live') return null;
  return createPortal(
    <div
      role="region" aria-label={w('live')} data-call-surface="" data-screen-share-live=""
      className={cn(
        'fixed left-1/2 top-[calc(0.5rem+env(safe-area-inset-top))] z-30 flex w-max max-w-[92vw] -translate-x-1/2 items-center gap-2.5 rounded-full border border-destructive/40 bg-card/95 py-1.5 pe-1.5 ps-4 text-foreground shadow-elevated ring-1 ring-foreground/10 backdrop-blur-xl',
        // On a narrow page a desk call made small is at its top (DeskCallWindow).
        'max-md:top-[calc(4.25rem+env(safe-area-inset-top))]',
      )}
    >
      <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-destructive motion-safe:animate-pulse" aria-hidden="true" />
      <span className="min-w-0 text-[13px] font-semibold leading-tight">{w('live')}</span>
      <Button type="button" size="sm" variant="destructive" className="h-8 shrink-0 rounded-full px-3 text-xs font-semibold" data-screen-share-stop="" onClick={share.stop}>
        <MonitorX className="h-4 w-4" aria-hidden="true" />
        {w('stop')}
      </Button>
    </div>,
    callLayer(),
  );
}
