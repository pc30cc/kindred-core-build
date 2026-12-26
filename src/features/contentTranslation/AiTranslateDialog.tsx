/**
 * AI Translate (docs/visitor-widget/P2D.md §7.3, §9): the one place of the
 * panel that can spend AI credit on the workspace's own texts. It counts first
 * (free), says what it uses, and starts only when a person presses the button
 * under that notice. What comes back are drafts; nothing is published here.
 *
 * One press is one `request_id`, sent in turns: after a lost connection "Go
 * on" sends the rest under the same id, and what was finished is not paid
 * again. `again` (texts that have a translation) needs a tick of its own.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Loader2, Sparkles } from 'lucide-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from '@/i18n';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Progress } from '@/components/ui/progress';
import { contentErrorCode, contentKeyOf } from '@/hooks/useContentTranslations';
import { useAiWalletSummary } from '@/hooks/useAiWalletSummary';
import { useEdition } from '@/hooks/useEdition';
import { formatApproxCost } from '@/lib/aiModelChoiceApi';
import { contentTranslationsApi, contentTranslationsKey } from '@/lib/content-translations-api';
import { randomUuid } from '@/lib/uuid';
import { CONTENT_TRANSLATION_LIMITS, type ContentTextKey } from '../../../shared/contentTranslation';
import { AI_WALLET_UNIT } from '../../../shared/planLimits';
import { contentErrorWords, languageName } from './words';

export interface AiTranslateDialogProps {
  workspaceId: string;
  languages: string[];
  /** These texts; without them everything missing or outdated of `kinds` (all, when absent too). */
  texts?: ContentTextKey[];
  kinds?: string[];
  /** The texts have a translation and are to be translated anew. */
  again?: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** After a run, whatever came of it: the drafts are there to read. */
  onDone?: () => void;
}

/** One language's texts still to be sent, and how many go in a turn. */
interface Work { language: string; keys: ContentTextKey[]; turn: number }
interface Outcome { drafts: number; kept: number; failed: Record<string, number>; stopped: string | null }

const NOTHING_YET: Outcome = { drafts: 0, kept: 0, failed: {}, stopped: null };
/** Turns that finish no text (one long article takes several), before the run gives up. */
const MAX_IDLE_TURNS = 40;
const left = (work: Work[]) => work.reduce((n, one) => n + one.keys.length, 0);

export function AiTranslateDialog({ workspaceId, languages, texts, kinds, again = false, open, onOpenChange, onDone }: AiTranslateDialogProps) {
  const { t, dir, locale } = useTranslation();
  const { formatAmount } = useEdition();
  const client = useQueryClient();
  const [picked, setPicked] = useState<string[]>(languages);
  const [agreed, setAgreed] = useState(false);
  const [phase, setPhase] = useState<'ask' | 'running' | 'done'>('ask');
  const [outcome, setOutcome] = useState<Outcome>(NOTHING_YET);
  const [work, setWork] = useState<Work[]>([]);
  const [total, setTotal] = useState(0);
  const [stopping, setStopping] = useState(false);
  const stop = useRef(false);
  const press = useRef('');

  // Each opening is a new question.
  const asked = JSON.stringify([languages, texts, kinds, again]);
  useEffect(() => {
    if (!open) return;
    setPicked(languages);
    setAgreed(false);
    setPhase('ask');
    setOutcome(NOTHING_YET);
    setStopping(false);
    press.current = randomUuid();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, asked]);
  // The page is left while a turn runs: that turn ends on the server, no other one starts.
  useEffect(() => {
    stop.current = false;
    return () => { stop.current = true; };
  }, []);

  const estimate = useQuery({
    queryKey: [...contentTranslationsKey(workspaceId), 'estimate', asked],
    queryFn: ({ signal }) => contentTranslationsApi.estimate(workspaceId, { languages, kinds, texts, ...(again ? { again: true } : {}) }, signal),
    enabled: open && phase === 'ask',
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
  const wallet = useAiWalletSummary(workspaceId, open).data;

  const sum = useMemo(() => {
    const chosen = picked.flatMap((language) => {
      const one = estimate.data?.languages[language];
      return one ? [{ language, ...one }] : [];
    });
    const add = (of: (one: (typeof chosen)[number]) => number) => chosen.reduce((n, one) => n + of(one), 0);
    const waiting = chosen.filter((one) => one.keys.length > 0);
    return {
      chosen: waiting,
      texts: add((one) => one.keys.length),
      characters: add((one) => one.characters),
      paidBefore: add((one) => one.paid_before),
      skipped: add((one) => one.skipped),
      cost: waiting.length && waiting.every((one) => one.cost) ? { amount: add((one) => one.cost?.amount ?? 0), currency: waiting[0].cost!.currency } : null,
    };
  }, [picked, estimate.data]);

  const number = (n: number) => new Intl.NumberFormat(locale).format(n);

  async function run(from: Work[], before: Outcome) {
    let todo = from;
    const so = { ...before, failed: { ...before.failed }, stopped: null as string | null };
    let idle = 0;
    setPhase('running');
    setStopping(false);
    stop.current = false;
    while (left(todo) > 0 && !stop.current && !so.stopped) {
      const [now, ...later] = todo[0].keys.length ? todo : todo.slice(1);
      const sent = now.keys.slice(0, now.turn);
      const rest = now.keys.slice(now.turn);
      try {
        const answer = await contentTranslationsApi.translate(workspaceId, {
          request_id: press.current, language: now.language, texts: sent, ...(again ? { again: true } : {}), accept_consumption: true,
        });
        const settled = new Set<string>();
        for (const one of answer.results) {
          if (one.status === 'more') continue;
          settled.add(contentKeyOf(one));
          if (one.status === 'draft') so.drafts += 1;
          else if (one.status === 'kept') so.kept += 1;
          else so.failed[one.error ?? 'generic'] = (so.failed[one.error ?? 'generic'] ?? 0) + 1;
        }
        todo = [{ ...now, keys: [...sent.filter((key) => !settled.has(contentKeyOf(key))), ...rest] }, ...later];
        idle = settled.size ? 0 : idle + 1;
        so.stopped = answer.stopped ?? (idle >= MAX_IDLE_TURNS ? 'ai_unavailable' : null);
      } catch (err) {
        so.stopped = contentErrorCode(err);
      }
      setWork(todo);
      setOutcome({ ...so });
    }
    setPhase('done');
    void client.invalidateQueries({ queryKey: contentTranslationsKey(workspaceId) });
    void client.invalidateQueries({ queryKey: ['ai-credit-snapshot', workspaceId] });
  }

  function start() {
    const next = sum.chosen.map((one) => ({
      language: one.language,
      keys: one.keys,
      // A turn of long texts holds fewer of them.
      turn: Math.max(1, Math.min(CONTENT_TRANSLATION_LIMITS.aiTexts, Math.floor(CONTENT_TRANSLATION_LIMITS.aiChars / Math.max(1, one.characters / one.keys.length)))),
    }));
    setWork(next);
    setTotal(left(next));
    void run(next, NOTHING_YET);
  }
  function close() {
    if (phase === 'running') return;
    onOpenChange(false);
    if (phase === 'done') onDone?.();
  }

  const failed = Object.entries(outcome.failed);
  const waiting = left(work);
  // The credit is used up or has no price: the same press would hear the same.
  const mayGoOn = waiting > 0 && outcome.stopped !== 'ai_allowance_exhausted' && outcome.stopped !== 'billing_rate_not_configured';
  const line = (label: string, value: string, name: string) => (
    <div className="flex items-baseline justify-between gap-3 py-1.5" data-estimate={name}>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="font-medium tabular-nums">{value}</dd>
    </div>
  );

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) close(); }}>
      <DialogContent
        dir={dir}
        className="sm:max-w-md"
        data-ai-translate={phase}
        onEscapeKeyDown={(e) => { if (phase === 'running') e.preventDefault(); }}
        onInteractOutside={(e) => { if (phase === 'running') e.preventDefault(); }}
      >
        <DialogHeader className="text-start">
          <DialogTitle className="flex items-center gap-2"><Sparkles className="h-4 w-4 text-primary" aria-hidden />{t('contentTranslation.ai.title')}</DialogTitle>
          <DialogDescription>{t('contentTranslation.ai.intro')}</DialogDescription>
        </DialogHeader>

        {phase === 'ask' && (
          <div className="space-y-4 text-sm">
            {languages.length > 1 && (
              <fieldset className="space-y-1">
                <legend className="text-xs text-muted-foreground">{t('contentTranslation.ai.languages')}</legend>
                {languages.map((language) => (
                  <label key={language} className="flex min-h-9 items-center gap-2">
                    <Checkbox checked={picked.includes(language)} onCheckedChange={(on) => setPicked((was) => (on ? [...was, language] : was.filter((one) => one !== language)))} />
                    {languageName(language, locale)}
                  </label>
                ))}
              </fieldset>
            )}
            <div aria-live="polite">
              {estimate.isFetching && <p className="flex items-center gap-2 text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" aria-hidden />{t('contentTranslation.ai.checking')}</p>}
              {!estimate.isFetching && estimate.isError && (
                <div className="space-y-2">
                  <p className="text-destructive">{t('contentTranslation.ai.checkFailed')} {contentErrorWords(t, contentErrorCode(estimate.error))}</p>
                  <Button type="button" size="sm" variant="outline" onClick={() => void estimate.refetch()}>{t('contentTranslation.page.retry')}</Button>
                </div>
              )}
              {!estimate.isFetching && estimate.data && sum.texts === 0 && <p>{t('contentTranslation.ai.nothing')}</p>}
              {!estimate.isFetching && estimate.data && sum.texts > 0 && (
                <dl className="divide-y divide-border/60">
                  {line(t('contentTranslation.ai.texts'), number(sum.texts), 'texts')}
                  {line(t('contentTranslation.ai.characters'), number(sum.characters), 'characters')}
                  {sum.paidBefore > 0 && line(t('contentTranslation.ai.paidBefore'), number(sum.paidBefore), 'paid-before')}
                  {sum.skipped > 0 && line(t('contentTranslation.ai.skipped'), number(sum.skipped), 'skipped')}
                  {sum.cost && line(t('contentTranslation.ai.cost'), formatApproxCost(sum.cost.amount, sum.cost.currency, locale), 'cost')}
                  {wallet && line(t('contentTranslation.ai.credit'), wallet.availableMinor !== null && wallet.currency
                    ? formatAmount(wallet.availableMinor, wallet.currency) : formatAmount(wallet.totalRemainingIrr, AI_WALLET_UNIT), 'credit')}
                </dl>
              )}
            </div>
            {!estimate.isFetching && sum.texts > 0 && (
              <>
                {!sum.cost && <p role="alert" className="text-destructive">{t('contentTranslation.ai.noPrice')}</p>}
                <p className="rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs leading-relaxed" data-consumption-notice>{t('contentTranslation.ai.notice')}</p>
                {again && (
                  <div className="space-y-1">
                    <label className="flex min-h-9 items-center gap-2">
                      <Checkbox checked={agreed} onCheckedChange={(on) => setAgreed(on === true)} data-again />
                      {t('contentTranslation.ai.againNotice')}
                    </label>
                    <p className="text-xs text-muted-foreground">{t('contentTranslation.ai.againHint')}</p>
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {phase === 'running' && (
          <div className="space-y-3 text-sm" aria-live="polite">
            <p className="flex items-center gap-2">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
              {stopping ? t('contentTranslation.ai.stopping') : t('contentTranslation.ai.running', { done: number(total - waiting), total: number(total) })}
            </p>
            <Progress value={total ? ((total - waiting) / total) * 100 : 0} aria-label={t('contentTranslation.ai.title')} />
            <p className="text-xs text-muted-foreground">{t('contentTranslation.ai.stay')}</p>
          </div>
        )}

        {phase === 'done' && (
          <div className="space-y-2 text-sm" role="status">
            {outcome.stopped && <p className="text-destructive" data-stopped={outcome.stopped}>{contentErrorWords(t, outcome.stopped)}</p>}
            {outcome.drafts > 0 && <p data-result="drafts">{t('contentTranslation.ai.resultDrafts', { count: number(outcome.drafts) })}</p>}
            {outcome.kept > 0 && <p data-result="kept">{t('contentTranslation.ai.resultKept', { count: number(outcome.kept) })}</p>}
            {failed.length > 0 && (
              <div data-result="failed">
                <p>{t('contentTranslation.ai.resultFailed', { count: number(failed.reduce((n, [, count]) => n + count, 0)) })}</p>
                <ul className="ms-4 list-disc text-xs text-muted-foreground">{failed.map(([code]) => <li key={code}>{contentErrorWords(t, code)}</li>)}</ul>
              </div>
            )}
            {waiting > 0 && <p data-result="left">{t('contentTranslation.ai.resultLeft', { count: number(waiting) })}</p>}
          </div>
        )}

        <DialogFooter>
          {phase === 'ask' && (
            <>
              <Button type="button" variant="outline" className="h-11 sm:h-10" onClick={close}>{t(sum.texts === 0 && estimate.data ? 'contentTranslation.ai.close' : 'contentTranslation.ai.cancel')}</Button>
              {sum.texts > 0 && (
                <Button type="button" className="h-11 sm:h-10" data-ai-start disabled={estimate.isFetching || !sum.cost || (again && !agreed)} onClick={start}>
                  {t('contentTranslation.ai.start', { count: number(sum.texts) })}
                </Button>
              )}
            </>
          )}
          {phase === 'running' && (
            <Button type="button" variant="outline" className="h-11 sm:h-10" disabled={stopping} onClick={() => { stop.current = true; setStopping(true); }}>{t('contentTranslation.ai.stop')}</Button>
          )}
          {phase === 'done' && (
            <>
              {mayGoOn && <Button type="button" variant="outline" className="h-11 sm:h-10" onClick={() => void run(work, outcome)}>{t('contentTranslation.ai.go')}</Button>}
              <Button type="button" className="h-11 sm:h-10" onClick={close}>{t(outcome.drafts > 0 ? 'contentTranslation.ai.done' : 'contentTranslation.ai.close')}</Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
