/**
 * One text of the workspace beside its translation (docs/visitor-widget/
 * P2D.md §9.1): written, corrected, reviewed, published and taken back here;
 * the original is only shown. What is typed belongs to the page, which asks
 * before it is left; a refused save keeps it and shows what is stored now.
 */
import { useId, useState, type ReactNode } from 'react';
import { ExternalLink, Loader2, Sparkles } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useTranslation } from '@/i18n';
import { textAttributes } from '@/components/inbox/translation/words';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { contentErrorCode, movedSince, seenOf, type SeenText, type useContentTranslationActions } from '@/hooks/useContentTranslations';
import { useWorkspacePath } from '@/hooks/useWorkspace';
import { toast } from '@/lib/toast';
import { toPersianDigits } from '@/lib/persian-digits';
import { cn } from '@/lib/utils';
import { AiAgentApiError } from '@/lib/ai-agent/client';
import { contentFallsBackWhenOutdated, contentTakenByAi, contentTextLength, type ContentTextView, type ContentTranslationStatus } from '../../../shared/contentTranslation';
import { articleTranslationPath, contentErrorWords, fieldName, languageName, ROW_BUTTON, storedWords, WARNING_NOTE } from './words';

const STATUS_STYLE: Record<ContentTranslationStatus, string> = {
  own: 'border-border text-muted-foreground',
  original: 'border-border text-muted-foreground',
  missing: 'border-border text-foreground',
  outdated: 'border-warning/50 bg-warning/10 text-warning',
  draft_generated: 'border-primary/40 bg-primary/10 text-primary',
  draft_reviewed: 'border-primary/40 text-primary',
  published: 'border-success/40 bg-success/10 text-success',
};

export function StatusBadge({ status }: { status: ContentTranslationStatus }) {
  const { t } = useTranslation();
  return <Badge variant="outline" data-status={status} className={cn('shrink-0 text-[10.5px] font-medium', STATUS_STYLE[status])}>{t(`contentTranslation.status.${status}`)}</Badge>;
}

/** Words being typed, and which version of the text they were written against. */
export interface TextEdit extends SeenText { words: string }

export interface TextRowProps {
  text: ContentTextView;
  language: string;
  /** What was typed and not saved, null when nothing was. */
  typed: TextEdit | null;
  onType: (edit: TextEdit | null) => void;
  actions: ReturnType<typeof useContentTranslationActions>;
  /** The plan has translations; without it a text can only be taken back or its draft deleted. */
  allowed: boolean;
  canPublish: boolean;
  /** Its item is published as a whole, by the page. */
  wholeItem: boolean;
  /** AI Translate for this text; `again`: it has a translation. */
  onAi: ((text: ContentTextView, again: boolean) => void) | null;
  /** Where a link led. */
  highlighted?: boolean;
}

export function TextRow({ text, language, typed, onType, actions, allowed, canPublish, wholeItem, onAi, highlighted }: TextRowProps) {
  const { t, dir, locale } = useTranslation();
  const wsPath = useWorkspacePath();
  const id = useId();
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [asked, setAsked] = useState<'discard' | 'unpublish' | null>(null);

  const { draft, published, status } = text;
  const field = fieldName(t, text);
  const words = typed?.words ?? storedWords(text);
  const dirty = typed !== null && typed.words !== storedWords(text);
  const type = (next: string) => onType({ ...seenOf(typed ?? text), words: next });
  // Somebody else's change, whether a refused save or a new read of the list brought it: said before these words go over it.
  const moved = dirty ? movedSince(typed, text) : null;
  const notice = moved ?? problem;
  const length = contentTextLength(words, text.format);
  const tooLong = length > text.max;
  const row = text.id ? { id: text.id, revision: text.revision } : null;
  const outdated = draft ? draft.outdated : published?.outdated === true;
  /** Why visitors read the original although this is published. */
  const original = published && !published.served
    ? t(contentFallsBackWhenOutdated(text.kind, text.field) ? 'contentTranslation.page.outdatedOriginal' : 'contentTranslation.page.outdatedFacts') : null;
  /** The text's language is the workspace's, which is only the likely one: a person who knows better still writes here. */
  const [writes, setWrites] = useState(false);
  /** Without asking for it anew. */
  const aiTakes = contentTakenByAi(status, draft?.origin);
  const readOnly = status === 'own' || (status === 'original' && !writes) || text.source === null;
  const multiline = text.format === 'text' || text.format === 'template' || text.format === 'html';

  /** One change; a refusal keeps what was typed, and what the server has now is shown beside it. */
  async function change(what: string, run: () => Promise<unknown>, said: string) {
    if (busy) return;
    setBusy(what);
    setProblem(null);
    try {
      await run();
      toast.success(said);
    } catch (err) {
      const code = contentErrorCode(err);
      setProblem(code);
      const now = err instanceof AiAgentApiError ? (err.body as { text?: ContentTextView } | null)?.text : undefined;
      if (now) actions.put(now, language);
      else if (code === 'translation_changed' || code === 'source_changed' || code === 'content_not_found') await actions.refresh();
    } finally {
      setBusy(null);
    }
  }
  const save = (publish: boolean) => change(publish ? 'publish' : 'save', async () => {
    const saved = await actions.save(text, language, words, publish);
    onType(null);
    actions.put(saved.text, language);
  }, t(publish ? 'contentTranslation.page.publishedDone' : 'contentTranslation.page.saved'));
  const listed = (what: string, run: () => Promise<unknown>, said: string) => change(what, async () => {
    await run();
    await actions.refresh();
  }, said);

  const button = (what: string, label: string, onClick: () => void, variant: 'default' | 'outline' | 'ghost' = 'outline', disabled = false, icon?: ReactNode) => (
    <Button type="button" size="sm" variant={variant} className={cn(ROW_BUTTON, 'gap-1.5')} data-action={what} disabled={!!busy || disabled} onClick={onClick}>
      {busy === what ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : icon}
      {label}
    </Button>
  );
  const screenLink = (to: string, label: string) => (
    <Link to={wsPath(to)} className="inline-flex min-h-6 w-fit items-center gap-1 text-xs font-medium text-primary underline-offset-4 hover:underline">
      {label}<ExternalLink className="h-3 w-3" aria-hidden />
    </Link>
  );
  const counter = (() => {
    const said = t('contentTranslation.page.counter', { count: length, max: text.max });
    return locale === 'fa' ? toPersianDigits(said) : said;
  })();
  const attributes = textAttributes(language);
  const block = 'whitespace-pre-wrap break-words rounded-lg border border-border/60 bg-muted/40 px-3 py-2 text-sm leading-relaxed';

  return (
    <div
      id={highlighted ? 'content-text' : undefined}
      data-content-text={`${text.kind}/${text.item_id}/${text.field}`}
      className={cn('space-y-3 p-4', highlighted && 'bg-primary/5')}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="min-w-0 break-words text-sm font-medium" id={`${id}-name`}>{field}</h3>
        <StatusBadge status={status} />
      </div>

      <div className="grid gap-3 md:grid-cols-2">
        <div className="min-w-0 space-y-1">
          <p className="text-[11px] text-muted-foreground">{t('contentTranslation.page.original')}</p>
          {text.source === null
            ? <p className={cn(block, 'text-muted-foreground')}>{t('contentTranslation.page.articleHere')}</p>
            : <p className={block} dir="auto" lang={text.source_language ?? undefined} data-original data-latin-digits="">{text.source}</p>}
          {screenLink(`/${text.screen}`, t('contentTranslation.page.openScreen'))}
        </div>

        <div className="min-w-0 space-y-2">
          {status === 'own' && (
            <div className="space-y-1">
              <p className="text-[11px] text-muted-foreground">{t('contentTranslation.page.ownHere')}</p>
              <p className={block} {...attributes} data-latin-digits="">{text.own}</p>
            </div>
          )}
          {status === 'original' && <p className="text-xs leading-relaxed text-muted-foreground">{t('contentTranslation.page.originalHere', { language: languageName(language, locale) })}</p>}
          {allowed && status === 'original' && readOnly && text.source !== null && button('write', t('contentTranslation.page.writeHere'), () => setWrites(true), 'ghost')}
          {text.source === null && status !== 'own' && status !== 'original' && screenLink(articleTranslationPath(text.screen, language), t('contentTranslation.page.openArticle'))}

          {!readOnly && (
            <div className="space-y-1">
              <div className="flex items-baseline justify-between gap-2">
                <label htmlFor={id} className="min-w-0 text-[11px] text-muted-foreground">{t('contentTranslation.page.translation', { field, language: languageName(language, locale) })}</label>
                <span id={`${id}-count`} className={cn('shrink-0 text-[10.5px] tabular-nums text-muted-foreground', tooLong && 'text-destructive')}>{counter}</span>
              </div>
              {multiline ? (
                <Textarea
                  id={id} value={words} rows={Math.min(8, Math.max(2, Math.ceil((text.source ?? '').length / 60)))} readOnly={!allowed} disabled={!!busy}
                  aria-invalid={tooLong || undefined} aria-describedby={`${id}-count`} data-latin-digits="" className="min-h-[44px] text-sm leading-relaxed" {...attributes}
                  onChange={(e) => type(e.target.value)}
                />
              ) : (
                <Input
                  id={id} value={words} readOnly={!allowed} disabled={!!busy} aria-invalid={tooLong || undefined} aria-describedby={`${id}-count`}
                  data-latin-digits="" className="h-11 text-sm sm:h-10" {...attributes} onChange={(e) => type(e.target.value)}
                />
              )}
            </div>
          )}

          {readOnly && dirty && (
            // The owner wrote this language on the text's own screen meanwhile: what was typed here is theirs to copy, then to drop.
            <div className="space-y-2" data-typed-left>
              <p className="whitespace-pre-wrap break-words rounded-lg border border-dashed border-border px-3 py-2 text-sm leading-relaxed" {...attributes} data-latin-digits="">{typed.words}</p>
              {button('undo', t('contentTranslation.page.undoEdit'), () => { onType(null); setProblem(null); }, 'ghost')}
            </div>
          )}
          {allowed && !readOnly && tooLong && (
            <p className="text-[11.5px] text-destructive">
              {draft?.too_long && !dirty ? t('contentTranslation.page.aiTooLong') : t('contentTranslation.page.tooLong', { max: text.max })}
            </p>
          )}
          {allowed && !readOnly && !dirty && status === 'draft_generated' && !tooLong && <p className="text-[11.5px] text-muted-foreground">{t('contentTranslation.page.aiDraft')}</p>}
          {!readOnly && (outdated || original) && (
            <p className={cn('text-[11.5px]', WARNING_NOTE)} data-outdated-note>
              {allowed && outdated && t('contentTranslation.page.stillRightHint')}{' '}
              {/* What visitors read of a page, its other parts decide too. */}
              {original ?? (published && !draft && !wholeItem && t('contentTranslation.page.outdatedServed'))}
            </p>
          )}
          {!readOnly && draft && published?.text && !original && (
            <div className="space-y-1" data-live>
              <p className="text-[11px] text-muted-foreground">{t('contentTranslation.page.liveNow')}</p>
              <p className={block} {...attributes} data-latin-digits="">{published.text}</p>
            </div>
          )}
          {notice && (
            <div role="alert" className="space-y-1 rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-[11.5px]">
              <p className="text-destructive">{contentErrorWords(t, notice)}</p>
              {notice === 'translation_changed' && dirty && storedWords(text) && (
                <>
                  <p className="text-muted-foreground">{t('contentTranslation.page.savedNow')}</p>
                  <p className="whitespace-pre-wrap break-words text-sm" {...attributes} data-saved-now data-latin-digits="">{storedWords(text)}</p>
                </>
              )}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            {allowed && !readOnly && (
              <>
                {dirty ? (
                  <>
                    {canPublish && !wholeItem && button('publish', t('contentTranslation.page.saveAndPublish'), () => void save(true), 'default', tooLong || !words.trim())}
                    {button('save', t('contentTranslation.page.save'), () => void save(false), canPublish && !wholeItem ? 'outline' : 'default', tooLong || !words.trim())}
                    {button('undo', t('contentTranslation.page.undoEdit'), () => { onType(null); setProblem(null); }, 'ghost')}
                  </>
                ) : (
                  <>
                    {outdated && storedWords(text) && button('still-right', t('contentTranslation.page.stillRight'), () => void save(published !== null && !draft && canPublish && !wholeItem), 'default', tooLong)}
                    {row && status === 'draft_generated' && button('review', t('contentTranslation.page.review'), () => void listed('review', () => actions.review([row]), t('contentTranslation.page.reviewedDone')), 'default', tooLong)}
                    {row && status === 'draft_reviewed' && canPublish && !wholeItem
                      && button('publish', t('contentTranslation.page.publish'), () => void listed('publish', () => actions.publish([row]), t('contentTranslation.page.publishedDone')), 'default')}
                  </>
                )}
                {onAi && !dirty && status !== 'original' && button('ai', aiTakes ? t('contentTranslation.ai.button') : t('contentTranslation.ai.again'),
                  () => onAi(text, !aiTakes), 'outline', false, <Sparkles className="h-3.5 w-3.5" aria-hidden />)}
              </>
            )}
            {row && draft && button('discard', t('contentTranslation.page.discard'), () => setAsked('discard'), 'ghost')}
            {row && published && canPublish && button('unpublish', t('contentTranslation.page.unpublish'), () => setAsked('unpublish'), 'ghost')}
          </div>
        </div>
      </div>

      <AlertDialog open={asked !== null} onOpenChange={(open) => { if (!open) setAsked(null); }}>
        <AlertDialogContent dir={dir}>
          <AlertDialogHeader className="text-start">
            <AlertDialogTitle>{t(asked === 'unpublish' ? 'contentTranslation.page.unpublishTitle' : 'contentTranslation.page.discardTitle')}</AlertDialogTitle>
            <AlertDialogDescription>{t(asked === 'unpublish' ? 'contentTranslation.page.unpublishBody' : 'contentTranslation.page.discardBody')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('contentTranslation.page.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (!row) return;
                if (asked === 'unpublish') void listed('unpublish', () => actions.unpublish([row]), t('contentTranslation.page.unpublishedDone'));
                else void listed('discard', () => actions.discard(row), t('contentTranslation.page.discarded'));
              }}
            >
              {t(asked === 'unpublish' ? 'contentTranslation.page.unpublish' : 'contentTranslation.page.discard')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
