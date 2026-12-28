/**
 * The draft as a visitor would go through it, drawn by the widget's own
 * module (runtime-flow.js) in the preview frame: every press is answered here
 * in the browser (previewRun), so trying it out asks the server for nothing
 * and writes nothing.
 */
import { useMemo, useState } from 'react';
import { Monitor, RotateCcw, Smartphone } from 'lucide-react';
import { useTranslation } from '@/i18n';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ModulePreview, type PreviewTold } from '@/features/widgetForms/ModulePreview';
import { usePreviewFlowWords, usePreviewLook, usePreviewTicketWords, usePreviewWords } from '@/features/widgetForms/usePreviewLook';
import { visitorLanguage } from '../../../shared/visitorLanguages';
import type { FlowAct, FlowDocument } from '../../../shared/widgetFlows';
import { pressed, previewRun, type PreviewAct, type PreviewWorld } from './previewRun';
import { flowWord } from './words';

/** The room the widget has on a phone, and in its panel on a desktop. */
const WIDTHS = { phone: 320, desktop: 400 } as const;

export function FlowPreview({ workspaceId, doc, world, languages, language }: {
  workspaceId: string;
  doc: FlowDocument;
  world: PreviewWorld;
  /** Those the visitors may have. */
  languages: readonly string[];
  /** The one the widget speaks. */
  language: string;
}) {
  const { t, locale } = useTranslation();
  const w = (key: string) => flowWord(t, locale, `preview.${key}`);
  const [picked, setPicked] = useState(language);
  const shown = languages.includes(picked) ? picked : language;
  const [width, setWidth] = useState<keyof typeof WIDTHS>('phone');
  const [acts, setActs] = useState<PreviewAct[]>([]);
  const [article, setArticle] = useState(false);

  const visitors = usePreviewLook(workspaceId, shown);
  const look = useMemo(() => ({ ...visitors, module: 'flow' as const }), [visitors]);
  const words = usePreviewFlowWords(shown);
  const formWords = usePreviewWords(shown);
  const ticketWords = usePreviewTicketWords(shown);
  const run = useMemo(() => previewRun(doc, acts, world), [doc, acts, world]);
  // The button of a ticket step reads as everywhere else in the widget: Core gives the module that word (`ticket`).
  const draw = useMemo(
    () => (words && formWords && ticketWords && run ? { state: run.state, words, ticket: ticketWords.create, formWords } : undefined),
    [words, formWords, ticketWords, run],
  );

  const onTold = (told: PreviewTold) => {
    setArticle(!!told.article);
    if (told.act && run) setActs(pressed(run.acts, told.act as FlowAct));
  };
  const again = () => { setActs([]); setArticle(false); };
  const note = article ? 'article' : run?.note;

  return (
    <section aria-label={w('title')} data-flow-preview className="min-w-0 space-y-2 lg:sticky lg:top-0 lg:self-start">
      <div className="flex flex-wrap items-center gap-2">
        <p className="me-auto text-xs font-medium">{w('title')}</p>
        {languages.length > 1 && (
          <Select value={shown} onValueChange={setPicked}>
            <SelectTrigger className="h-9 w-32 text-xs" aria-label={w('language')}><SelectValue /></SelectTrigger>
            <SelectContent>{languages.map((id) => <SelectItem key={id} value={id}>{visitorLanguage(id)?.name ?? id}</SelectItem>)}</SelectContent>
          </Select>
        )}
        <div role="group" aria-label={w('width')} className="flex gap-1 rounded-lg border border-border bg-secondary/40 p-0.5">
          {([['phone', Smartphone], ['desktop', Monitor]] as const).map(([one, Icon]) => (
            <Button key={one} type="button" size="icon" variant={one === width ? 'default' : 'ghost'} className="h-8 w-8" aria-pressed={one === width} aria-label={w(one)} title={w(one)} onClick={() => setWidth(one)}>
              <Icon className="h-4 w-4" aria-hidden />
            </Button>
          ))}
        </div>
      </div>
      {run
        ? <div className="mx-auto w-full" style={{ maxWidth: WIDTHS[width] }}><ModulePreview look={look} draw={draw} onTold={onTold} /></div>
        : <p className="rounded-xl border border-dashed border-border p-4 text-xs text-muted-foreground">{w('empty')}</p>}
      <p role="status" data-preview-note={note ?? undefined} className={note ? 'rounded-lg bg-muted/60 p-2.5 text-xs leading-relaxed' : 'sr-only'}>{note ? w(note) : ''}</p>
      {run && (
        <Button type="button" variant="outline" size="sm" className="h-11 sm:h-8" data-preview-restart disabled={!acts.length && !article} onClick={again}>
          <RotateCcw className="me-1 h-3.5 w-3.5" aria-hidden />{w('restart')}
        </Button>
      )}
      <p className="text-[11px] leading-relaxed text-muted-foreground">{w('hint')}</p>
    </section>
  );
}
