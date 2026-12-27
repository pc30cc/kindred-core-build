/**
 * The editor of one coupon. Nothing is saved until Save is pressed; leaving
 * with changes asks first; one somebody else changed meanwhile is never
 * overwritten without a word. Without the plan a kept coupon can be edited
 * and turned off, not on.
 */
import { useId, useRef, useState, type ReactNode } from 'react';
import { Loader2 } from 'lucide-react';
import { useTranslation } from '@/i18n';
import { AiAgentApiError } from '@/lib/ai-agent/client';
import { cn } from '@/lib/utils';
import { toast } from '@/hooks/use-toast';
import { askFirst, sameInput, useUnsavedChanges } from '@/features/unsaved/unsavedChanges';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { cleanCouponInput, SHOP_LIMITS, type CouponInput, type CouponProblem, type WorkspaceCoupon } from '../../../shared/widgetShop';
import { SHOP_WORDS } from '../../../shared/widgetShopWords';
import { conflictingCoupon, couponInputOf, refusedCouponField, type CouponStore } from './api';
import { MomentField } from './MomentField';
import { useCouponChanges } from './useCoupons';
import { couponErrorWords, shopWords } from './words';

type Field = keyof CouponInput;
type Problem = { field: Field; problem: CouponProblem };

const EMPTY: CouponInput = { code: '', title: '', terms: '', success: '', store_origin: null, starts_at: null, ends_at: null, enabled: true };
const host = (origin: string) => origin.replace(/^https?:\/\//i, '');

export function CouponEditor({ workspaceId, coupon, stores, planned, timeZone, onClose }: {
  workspaceId: string;
  /** Null: a new one. */
  coupon: WorkspaceCoupon | null;
  stores: readonly CouponStore[];
  planned: boolean;
  timeZone: string;
  onClose: () => void;
}) {
  const { t, dir, locale } = useTranslation();
  const w = shopWords(t, locale);
  const id = useId();
  const form = useRef<HTMLFormElement>(null);
  const { save } = useCouponChanges(workspaceId);

  /** What the server holds, as far as this editor knows. */
  const [base, setBase] = useState(coupon);
  const [draft, setDraft] = useState<CouponInput>(() => (coupon ? couponInputOf(coupon) : EMPTY));
  /** Read again from another version: fields that keep their own text start over. */
  const [reads, setReads] = useState(0);
  const [pressed, setPressed] = useState(false);
  const [refused, setRefused] = useState<{ draft: CouponInput; found: Problem } | null>(null);
  const [theirs, setTheirs] = useState<WorkspaceCoupon | null>(null);
  const [gone, setGone] = useState(false);

  const dirty = !sameInput(draft, base ? couponInputOf(base) : EMPTY);
  const left = useUnsavedChanges(dirty);
  const cleaned = cleanCouponInput(draft);
  const own: Problem | null = cleaned.ok === false ? cleaned : null;
  // The server's word on exactly this text, where the page saw nothing wrong.
  const found = own ?? (refused?.draft === draft ? refused.found : null);
  const shown = pressed ? found : null;
  const change = (next: Partial<CouponInput>) => setDraft((now) => ({ ...now, ...next }));

  const problemText = ({ field, problem }: Problem): string => {
    if (problem === 'invalid') {
      if (field === 'code' || field === 'store_origin') return w(`fieldProblems.${field}`);
      if (field === 'starts_at' || field === 'ends_at') return w('fieldProblems.date');
    }
    return w(`problems.${problem}`);
  };
  const show = (problem: Problem) => {
    setPressed(true);
    requestAnimationFrame(() => form.current?.querySelector<HTMLElement>(`[data-coupon-field="${problem.field}"] :is(input, textarea, select)`)?.focus());
  };

  const store = async (over: WorkspaceCoupon | null) => {
    if (save.isPending) return;
    if (cleaned.ok === false) { show(cleaned); return; }
    try {
      await save.mutateAsync(over ? { update: over, to: cleaned.value } : { create: cleaned.value });
      left();
      toast({ title: w('editor.saved') });
      onClose();
    } catch (err) {
      const now = conflictingCoupon(err);
      const part = refusedCouponField(err);
      if (now) setTheirs(now);
      else if (part) { setRefused({ draft, found: part }); show(part); }
      else if (over && err instanceof AiAgentApiError && err.status === 404) { setBase(null); setTheirs(null); setGone(true); }
      else toast({ title: w('errors.title'), description: couponErrorWords(t, w, err), variant: 'destructive' });
    }
  };
  const close = () => { if (!save.isPending) askFirst(() => { left(); onClose(); }); };

  /** A labelled field with its line of help, or what is wrong with it. */
  const field = (name: Field, hint: string | null, control: (at: { id: string; invalid: boolean; describedBy: string }) => ReactNode, count?: number) => {
    const wrong = shown?.field === name ? problemText(shown) : null;
    const [fieldId, says] = [`${id}-${name}`, `${id}-${name}-says`];
    return (
      <div className="min-w-0 space-y-1" data-coupon-field={name}>
        <Label htmlFor={fieldId} className="text-xs font-medium">{w(`editor.${({ store_origin: 'store', starts_at: 'startsAt', ends_at: 'endsAt' } as Partial<Record<Field, string>>)[name] ?? name}`)}</Label>
        {control({ id: fieldId, invalid: !!wrong, describedBy: says })}
        <p id={says} className={cn('flex justify-between gap-3 text-[11px]', wrong ? 'text-destructive' : 'text-muted-foreground')}>
          <span>{wrong ?? hint}</span>
          {count !== undefined && <span className={cn('shrink-0 tabular-nums', [...draft[name] as string].length > count && 'text-destructive')} aria-hidden><bdi dir="ltr">{[...draft[name] as string].length}/{count}</bdi></span>}
        </p>
      </div>
    );
  };
  const storeGone = draft.store_origin && !stores.some((s) => s.origin === draft.store_origin) ? draft.store_origin : null;
  const code = draft.code.trim().toLowerCase();
  const codeSaid = code.length > 2 && `${draft.title}\n${draft.terms}\n${draft.success}`.toLowerCase().includes(code);
  const canTurnOn = planned || base?.enabled === true || draft.enabled;
  // Quoted inside a sentence: without its own full stop.
  const word = (SHOP_WORDS[locale as keyof typeof SHOP_WORDS]?.copied ?? SHOP_WORDS.en.copied).replace(/\.$/, '');

  return (
    <Dialog open onOpenChange={(next) => { if (!next) close(); }}>
      <DialogContent
        dir={dir} data-coupon-editor className="flex max-h-[calc(100dvh-1rem)] max-w-xl flex-col gap-0 overflow-hidden p-0"
        // A press beside it is no answer to "are you done".
        onInteractOutside={(e) => e.preventDefault()}
      >
        <DialogHeader className="shrink-0 space-y-1 border-b border-border p-4 pe-12 text-start sm:text-start">
          <DialogTitle className="text-base">{w(base ? 'editor.editTitle' : 'editor.newTitle')}</DialogTitle>
          <DialogDescription className="text-xs">{w('editor.description')}</DialogDescription>
        </DialogHeader>
        <form
          ref={form} id={`${id}-form`} noValidate className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4"
          onSubmit={(e) => { e.preventDefault(); void store(base); }}
        >
          {theirs && (
            <div role="alert" data-coupon-conflict className="space-y-2 rounded-lg border border-warning/40 bg-warning/10 p-3 text-xs leading-relaxed">
              <p>{w('conflict.title')}</p>
              <div className="flex flex-wrap gap-2">
                <Button type="button" size="sm" variant="outline" onClick={() => { setBase(theirs); setDraft(couponInputOf(theirs)); setTheirs(null); setPressed(false); setReads((n) => n + 1); }}>{w('conflict.theirs')}</Button>
                <Button type="button" size="sm" variant="outline" disabled={save.isPending} onClick={() => { setBase(theirs); setTheirs(null); void store(theirs); }}>{w('conflict.mine')}</Button>
              </div>
            </div>
          )}
          {gone && <p role="alert" className="rounded-lg border border-warning/40 bg-warning/10 p-3 text-xs">{w('gone')}</p>}

          {field('code', w('editor.codeHint'), (at) => (
            <Input
              id={at.id} dir="ltr" data-latin-digits="" autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} className="h-11 font-mono sm:h-10" maxLength={SHOP_LIMITS.couponCode * 2}
              value={draft.code} aria-invalid={at.invalid || undefined} aria-describedby={at.describedBy} onChange={(e) => change({ code: e.target.value })}
            />
          ))}
          {field('title', w('editor.titleHint'), (at) => (
            <Input
              id={at.id} dir="auto" className="h-11 sm:h-10" value={draft.title}
              aria-invalid={at.invalid || undefined} aria-describedby={at.describedBy} onChange={(e) => change({ title: e.target.value })}
            />
          ), SHOP_LIMITS.couponTitle)}
          {field('terms', w('editor.termsHint'), (at) => (
            <Textarea
              id={at.id} dir="auto" rows={3} value={draft.terms}
              aria-invalid={at.invalid || undefined} aria-describedby={at.describedBy} onChange={(e) => change({ terms: e.target.value })}
            />
          ), SHOP_LIMITS.couponTerms)}
          {codeSaid && <p role="status" data-coupon-code-said className="rounded-lg border border-warning/40 bg-warning/10 p-3 text-xs leading-relaxed">{w('editor.codeInText')}</p>}
          {field('success', w('editor.successHint', { word }), (at) => (
            <Input
              id={at.id} dir="auto" className="h-11 sm:h-10" value={draft.success}
              aria-invalid={at.invalid || undefined} aria-describedby={at.describedBy} onChange={(e) => change({ success: e.target.value })}
            />
          ), SHOP_LIMITS.couponSuccess)}
          {field('store_origin', null, (at) => (
            <select
              id={at.id} value={draft.store_origin ?? ''} aria-invalid={at.invalid || undefined} aria-describedby={at.describedBy}
              className="h-11 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:h-10"
              onChange={(e) => change({ store_origin: e.target.value || null })}
            >
              <option value="">{w('coupons.everywhere')}</option>
              {stores.map((s) => <option key={s.origin} value={s.origin}>{s.name || host(s.origin)}</option>)}
              {storeGone && <option value={storeGone}>{w('editor.storeGone', { store: host(storeGone) })}</option>}
            </select>
          ))}
          <div className="space-y-3" key={reads}>
            {(['starts_at', 'ends_at'] as const).map((name) => (
              <div key={name}>
                {field(name, null, (at) => (
                  <MomentField
                    id={at.id} label={w(name === 'starts_at' ? 'editor.startsAt' : 'editor.endsAt')} value={draft[name]} timeZone={timeZone} dayTime={name === 'starts_at' ? '00:00' : '23:59'}
                    invalid={at.invalid} describedBy={`${at.describedBy} ${id}-zone`} onChange={(next) => change({ [name]: next })}
                  />
                ))}
              </div>
            ))}
            <p id={`${id}-zone`} className="text-[11px] text-muted-foreground">{w('editor.zone', { zone: timeZone })}</p>
          </div>
          <div className="flex items-center justify-between gap-4 rounded-lg border border-border/70 bg-muted/30 p-3">
            <div className="min-w-0">
              <Label htmlFor={`${id}-enabled`} className="text-sm">{w('editor.enabled')}</Label>
              <p id={`${id}-enabled-says`} className="text-[11px] text-muted-foreground">{w(canTurnOn ? 'editor.enabledHint' : 'editor.enabledLocked')}</p>
            </div>
            <Switch id={`${id}-enabled`} checked={draft.enabled} disabled={!canTurnOn} aria-describedby={`${id}-enabled-says`} onCheckedChange={(enabled) => change({ enabled })} />
          </div>
        </form>
        <DialogFooter className="shrink-0 gap-2 border-t border-border p-4">
          <Button type="button" variant="outline" className="h-11 sm:h-10" disabled={save.isPending} onClick={close}>{w('editor.cancel')}</Button>
          <Button type="submit" form={`${id}-form`} className="h-11 sm:h-10" disabled={save.isPending || !!theirs}>
            {save.isPending && <Loader2 className="me-1.5 h-4 w-4 animate-spin" aria-hidden />}{w(save.isPending ? 'editor.saving' : 'editor.save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
