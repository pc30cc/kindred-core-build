/**
 * What a visitor gets, drawn by the widget's own module in the workspace's
 * template and colour, in a frame that can reach neither the panel nor the
 * network of the widget: nothing entered there is sent.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from '@/i18n';
import { cn } from '@/lib/utils';
import { PREVIEW_SOURCE, previewDocument, type PreviewLook, type PreviewState } from './previewDocument';
import { formWord } from './words';

/** Between two keys pressed the frame is not drawn again. */
const SETTLE_MS = 250;
const HEIGHT = { min: 120, max: 1600, start: 280 };

/** What is pressed in a guided flow: where it leads is the panel's to say. */
export interface PreviewTold { act?: unknown; article?: unknown }

export function ModulePreview({ look, draw, className, onTold }: {
  look: PreviewLook;
  /** The module's own options (the header of runtime-form.js); undefined while they are on their way. */
  draw: Record<string, unknown> | undefined;
  className?: string;
  onTold?: (told: PreviewTold) => void;
}) {
  const { t } = useTranslation();
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [shown, setShown] = useState<{ document: string; state: PreviewState | null; height: number }>({ document: '', state: null, height: HEIGHT.start });
  const doc = useMemo(() => previewDocument(look), [look]);
  const state = shown.document === doc ? shown.state : null;
  const ready = state !== null;
  const heard = useRef(onTold);
  heard.current = onTold;
  /** A press waits for its answer: no time to settle then. */
  const waited = useRef(false);

  useEffect(() => {
    const hear = (e: MessageEvent) => {
      const data = e.data as { source?: unknown; state?: PreviewState; height?: unknown } & PreviewTold | null;
      if (!frameRef.current || e.source !== frameRef.current.contentWindow || data?.source !== PREVIEW_SOURCE || !data.state) return;
      const height = Math.min(HEIGHT.max, Math.max(HEIGHT.min, Number(data.height) || HEIGHT.start));
      setShown((now) => (now.document === doc && now.state === data.state && now.height === height ? now : { document: doc, state: data.state!, height }));
      if (!data.act && !data.article) return;
      waited.current = true;
      heard.current?.({ act: data.act, article: data.article });
    };
    window.addEventListener('message', hear);
    return () => window.removeEventListener('message', hear);
  }, [doc]);

  const drawn = JSON.stringify(draw);
  useEffect(() => {
    if (!ready || drawn === undefined) return undefined;
    const timer = setTimeout(() => {
      // The frame has no origin of its own (sandbox), so it can be named only by "*"; nothing in it is private.
      frameRef.current?.contentWindow?.postMessage({ source: PREVIEW_SOURCE, draw: JSON.parse(drawn) }, '*');
    }, waited.current ? 0 : SETTLE_MS);
    waited.current = false;
    return () => clearTimeout(timer);
  }, [ready, drawn]);

  return (
    <div data-module-preview={look.module ?? 'form'} data-state={state ?? 'loading'} className={cn('overflow-hidden rounded-xl border border-border bg-white', className)}>
      {state === 'missing' && <p role="status" className="p-4 text-xs text-neutral-600">{formWord(t, 'preview.missing')}</p>}
      <iframe
        key={doc}
        ref={frameRef}
        title={formWord(t, 'preview.frame')}
        srcDoc={doc}
        hidden={state === 'missing'}
        className="block w-full border-0"
        style={{ height: shown.height }}
        sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox"
      />
    </div>
  );
}
