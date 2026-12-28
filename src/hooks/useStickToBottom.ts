import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';

/**
 * Keeps a message list pinned to its newest message.
 *
 * Scrolling once, when the messages first render, is not enough: an image or
 * a file card finishes loading AFTER that scroll and grows the content under
 * it, which leaves the newest message sitting below the fold. The widget hit
 * exactly this and solved it by re-pinning on every content resize; the
 * operator inbox had the naive version — a single smooth `scrollIntoView`
 * keyed on message COUNT, so opening a different conversation with the same
 * number of messages did not scroll at all.
 *
 * Two behaviours, deliberately different:
 *   - Opening a conversation jumps instantly to the bottom. A smooth scroll
 *     through a thousand messages is a long, useless animation.
 *   - A message arriving while you are already at the bottom scrolls
 *     smoothly. One arriving while you are reading history does NOT — being
 *     yanked away mid-sentence is worse than missing a scroll. The reader's
 *     own message is the exception: they are shown what they sent.
 *
 * The inbox renders its thread pane only once something is selected, and
 * again after the Colleagues view, while the refs keep their identity. So the
 * hook follows the ELEMENTS: a pane that appears later is listened to and
 * observed like one that was there from the start, and it opens at its
 * newest message.
 */
export interface StickToBottomOptions {
  /** Changing this is "a different conversation opened" — jump, don't glide. */
  conversationKey: string | null | undefined;
  /** Changing this is "the messages changed" — glide, if we were pinned. */
  revision: unknown;
  /** The newest message is the reader's own: they wrote it, so they are shown it. */
  own?: boolean;
  /** Treated as "at the bottom" within this many pixels. */
  threshold?: number;
}

export function useStickToBottom(
  containerRef: RefObject<HTMLElement | null>,
  contentRef: RefObject<HTMLElement | null>,
  { conversationKey, revision, own = false, threshold = 80 }: StickToBottomOptions,
): void {
  /** False once the reader scrolls up; true again when they come back down. */
  const pinnedRef = useRef(true);
  /** What the last jump was for: this conversation, in this pane. */
  const openedRef = useRef<{ key: string | null | undefined; pane: HTMLElement } | null>(null);
  const [pane, setPane] = useState<HTMLElement | null>(null);
  const [content, setContent] = useState<HTMLElement | null>(null);

  // After every commit, before the paint: a no-op unless an element changed.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- a ref's element changes without telling
  useLayoutEffect(() => {
    setPane(containerRef.current);
    setContent(contentRef.current);
  });

  // Track whether the reader is at the bottom. Passive: never blocks scroll.
  useEffect(() => {
    if (!pane) return;
    let last = { top: pane.scrollTop, content: pane.scrollHeight, height: pane.clientHeight };
    const onScroll = () => {
      const now = { top: pane.scrollTop, content: pane.scrollHeight, height: pane.clientHeight };
      // Short of the end while gliding down to it, or because the content or
      // the pane has just changed its size, is no reader who left it.
      const left = now.top <= last.top && now.content === last.content && now.height === last.height;
      if (now.content - now.top - now.height < threshold) pinnedRef.current = true;
      else if (left) pinnedRef.current = false;
      last = now;
    };
    pane.addEventListener('scroll', onScroll, { passive: true });
    return () => pane.removeEventListener('scroll', onScroll);
  }, [pane, threshold]);

  // Re-pin whenever the content grows under us — a late image, a file card,
  // a font swap — or the pane gets shorter, as the message box under it does
  // when it grows. Only while pinned, so it never fights a reader who has
  // deliberately scrolled up.
  useEffect(() => {
    if (!pane || !content || typeof ResizeObserver !== 'function') return;
    const observer = new ResizeObserver(() => {
      if (pinnedRef.current) pane.scrollTo({ top: pane.scrollHeight, behavior: 'auto' });
    });
    observer.observe(content);
    observer.observe(pane);
    return () => observer.disconnect();
  }, [pane, content]);

  useEffect(() => {
    if (!pane) return;
    const scrollToBottom = (behavior: ScrollBehavior) => pane.scrollTo({ top: pane.scrollHeight, behavior });
    const last = openedRef.current;
    openedRef.current = { key: conversationKey, pane };

    if (!last || last.key !== conversationKey || last.pane !== pane) {
      // A freshly opened conversation always starts at its newest message,
      // whatever the reader was doing in the previous one.
      pinnedRef.current = true;
      scrollToBottom('auto');
      // The first paint can precede layout of the rows themselves, so take
      // the next frame too. The ResizeObserver above covers everything that
      // lands later.
      const raf = requestAnimationFrame(() => scrollToBottom('auto'));
      return () => cancelAnimationFrame(raf);
    }
    if (own) pinnedRef.current = true;
    if (pinnedRef.current) scrollToBottom('smooth');
  }, [pane, conversationKey, revision, own]);
}
