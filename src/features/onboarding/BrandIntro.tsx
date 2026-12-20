/**
 * The first moment of the guide, on a person's first sign-in only: the
 * brand, full screen, for about three seconds, then the welcome card.
 *
 *  - The Iranian edition with its own kit (no logo uploaded by the Super
 *    Admin): the kit's logo builds itself, as in the brand's stories (owner,
 *    2026-12-20), with the tagline under it.
 *  - Any other brand (RESPOK, or an uploaded logo): its logo comes in softly,
 *    then the tagline.
 *
 * A click, Enter, Esc or "Skip" ends it at once; under reduced motion it is
 * not shown at all.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from '@/i18n';
import { brandName, useBrandVersion } from '@/lib/brand';
import { useBrandAssets } from '@/lib/brandAssets';
import { useInternationalMode } from '@/lib/internationalMode';
import { useWebyarKit } from '@/lib/webyarBrand';
import { BrandImage, BrandLogo } from '@/components/brand/BrandLogo';
import { SHIPS_IRAN_KIT } from '../../../shared/buildBrand';
import { KitLogoBuild } from './kitLogoBuild';

/** The kit's animation runs 3.3 s, its last 0.45 s fading out (the story's timing). */
const KIT_MS = 2850;
const GENERIC_MS = 2300;
const LEAVE_MS = 450;

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * `onLeave`: the intro starts to fade (what comes next can be drawn under it);
 * `onDone`: it is gone.
 */
export function BrandIntro({ onDone, onLeave }: { onDone: () => void; onLeave?: () => void }) {
  const { t, locale, dir } = useTranslation();
  useBrandVersion();
  const intlMode = useInternationalMode();
  const kitEdition = useWebyarKit();
  const assets = useBrandAssets();
  const kit = SHIPS_IRAN_KIT && kitEdition && !intlMode && assets.source !== 'custom';
  const name = brandName(locale);
  const [leaving, setLeaving] = useState(false);
  const ended = useRef(false);
  const skipRef = useRef<HTMLButtonElement>(null);
  const doneRef = useRef(onDone);
  doneRef.current = onDone;
  const leaveRef = useRef(onLeave);
  leaveRef.current = onLeave;
  const leaveTimer = useRef<number | undefined>(undefined);

  const finish = useCallback(() => {
    if (ended.current) return;
    ended.current = true;
    setLeaving(true);
    leaveRef.current?.();
    leaveTimer.current = window.setTimeout(() => doneRef.current(), LEAVE_MS);
  }, []);
  // Taken away while it fades (the person went on with the card under it):
  // its end is no longer news.
  useEffect(() => () => window.clearTimeout(leaveTimer.current), []);

  useEffect(() => {
    if (prefersReducedMotion()) {
      ended.current = true;
      doneRef.current();
      return;
    }
    skipRef.current?.focus({ preventScroll: true });
    const id = window.setTimeout(finish, kit ? KIT_MS : GENERIC_MS);
    return () => window.clearTimeout(id);
  }, [finish, kit]);

  const tagline = (
    <>
      {t('onboarding.intro.taglineLead')}
      <b className="font-bold">{t('onboarding.intro.taglineEmphasis')}</b>
    </>
  );

  return createPortal(
    <div
      dir={dir}
      role="dialog"
      aria-modal="true"
      aria-label={name}
      data-onboarding="intro"
      data-leaving={leaving ? '' : undefined}
      onClick={finish}
      onKeyDown={(e) => {
        if (e.key === 'Escape' || e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          finish();
        }
      }}
      className={
        kit
          ? 'ob-intro ob-intro-in fixed inset-0 z-[95] flex cursor-pointer flex-col items-center justify-center gap-8 px-6'
          : 'ob-intro ob-intro-generic ob-intro-in fixed inset-0 z-[95] flex cursor-pointer flex-col items-center justify-center gap-7 px-6'
      }
    >
      {/* SHIPS_IRAN_KIT again, inline: the RESPOK build drops the kit's drawing with this branch. */}
      {SHIPS_IRAN_KIT && kit ? (
        <>
          <KitLogoBuild label={name} />
          <p className="ob-tagline m-0 text-center text-xl font-medium leading-relaxed sm:text-[26px]">{tagline}</p>
        </>
      ) : (
        <>
          <div className="ob-brand-in flex items-center gap-3">
            {assets.lockup ? (
              <BrandImage variant="lockup" alt={name} className="h-14 sm:h-16" />
            ) : (
              <>
                <BrandLogo className="h-14 w-14 rounded-2xl" alt={name} />
                {name && <span className="text-3xl font-bold text-foreground">{name}</span>}
              </>
            )}
          </div>
          <p className="ob-brand-tagline m-0 text-center text-lg font-medium leading-relaxed text-foreground/80 sm:text-2xl">
            {t('onboarding.intro.taglineLead')}
            <b className="font-bold text-primary">{t('onboarding.intro.taglineEmphasis')}</b>
          </p>
        </>
      )}
      <button
        ref={skipRef}
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          finish();
        }}
        className="absolute bottom-6 rounded-full px-4 py-2 text-sm font-medium text-foreground/60 transition-colors hover:bg-foreground/5 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {t('onboarding.intro.skip')}
      </button>
    </div>,
    document.body,
  );
}
