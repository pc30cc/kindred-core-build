/**
 * Models and prices tab: every catalog model across providers, sorted by
 * cost per conversation (the server's order: the same formula customers are
 * charged by), with its status, capabilities, provider price (USD per 1M),
 * customer price (Toman in Iran; USD/TRY elsewhere), and the two switches.
 * "Edit price" publishes a new rate-card version; "No price, no route": a
 * model without one cannot be enabled (the server answers price_required).
 */
import { useMemo, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { Download, Loader2, Plus, TestTube } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import { toast } from '@/hooks/use-toast';
import { useI18n } from '@/i18n';
import { formatDate } from '@/lib/date';
import { aiModelsApi, type AiModelRow, type AiModelsOverview } from '@/lib/aiModelsApi';
import { conversationCostIrr } from '../../../shared/ai/conversationCost';
import { decimalText } from '@/lib/asciiDigits';
import { MODEL_CATALOG_AS_OF } from '../../../shared/ai/modelCatalog';
import { formatCount, formatCustomer, formatUsd } from './format';
import { Latin, TLatin } from './shared';
import { customerAmount, errorText, priceErrorText, useRefreshOverview } from './logic';

function StatusBadges({ row }: { row: AiModelRow }) {
  const { t, locale } = useI18n();
  const badges: Array<{ key: string; text: string; tone: string }> = [];
  badges.push({
    key: 'life',
    text: t(`adminAiModels.models.status.${row.lifecycle}` as never),
    tone: row.lifecycle === 'active' ? 'text-emerald-500' : row.lifecycle === 'deprecated' ? 'text-amber-500' : 'text-destructive',
  });
  if (row.retiresAt && row.lifecycle !== 'retired') {
    badges.push({ key: 'retires', text: t('adminAiModels.models.status.retiresAt', { date: formatDate(row.retiresAt, undefined, locale) }), tone: 'text-amber-500' });
  }
  if (row.notListedByProvider) badges.push({ key: 'listed', text: t('adminAiModels.models.status.notListed'), tone: 'text-amber-500' });
  if (row.health.state !== 'ok') {
    badges.push({ key: 'health', text: t(`adminAiModels.models.status.${row.health.state}` as never), tone: 'text-destructive' });
  }
  if (row.chainPosition !== null) {
    badges.push({ key: 'chain', text: t('adminAiModels.models.status.inChain', { n: row.chainPosition + 1 }), tone: 'text-primary' });
  }
  return (
    <div className="flex flex-wrap gap-1 max-md:justify-end">
      {badges.map((b) => (
        <Badge key={b.key} variant="outline" className={`h-5 whitespace-nowrap text-[10px] ${b.tone}`} data-badge={b.key}>{b.text}</Badge>
      ))}
    </div>
  );
}

function PriceDialog({ row, overview, onClose }: { row: AiModelRow; overview: AiModelsOverview; onClose: () => void }) {
  const { t, locale } = useI18n();
  const refresh = useRefreshOverview();
  const embedding = row.kind === 'embedding';
  const [input, setInput] = useState(row.price?.input ?? '');
  const [output, setOutput] = useState(row.price?.output ?? '');
  const [cached, setCached] = useState(row.price?.cachedInput ?? '');
  const [emb, setEmb] = useState(row.price?.embedding ?? '');
  const s = row.suggestedPrice;
  /** What the fields say, as the API reads it: the preview and the publish are of the same figures. */
  const typed = { input: decimalText(input), output: decimalText(output), cachedInput: decimalText(cached), embedding: decimalText(emb) };

  const previewIrr = embedding ? null : conversationCostIrr({
    price: { input: typed.input, output: typed.output }, fxUsdToIrr: overview.fxUsdToIrr, multiplier: overview.multiplier, profile: overview.profile,
  });

  const publish = useMutation({
    mutationFn: () => aiModelsApi.publishPrice(row.provider, row.model, embedding
      ? { embedding: typed.embedding }
      : { input: typed.input, output: typed.output, ...(typed.cachedInput ? { cachedInput: typed.cachedInput } : {}) }),
    onSuccess: async () => {
      await refresh();
      toast({ title: t('adminAiModels.price.published') });
      onClose();
    },
    onError: (err) => toast({ title: priceErrorText(t, err), variant: 'destructive' }),
  });

  const field = (id: string, label: string, value: string, set: (v: string) => void) => (
    <div className="space-y-1">
      <Label htmlFor={id} className="text-xs">{label}</Label>
      <Input id={id} dir="ltr" inputMode="decimal" value={value} onChange={(e) => set(e.target.value)} placeholder="0.00" />
    </div>
  );

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle><TLatin text={(v) => t('adminAiModels.price.title', v)} values={{ model: row.model }} /></DialogTitle>
          <DialogDescription>{t('adminAiModels.price.hint')}</DialogDescription>
        </DialogHeader>
        {s && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/60 p-2 text-xs text-muted-foreground">
            <span>
              {embedding
                ? t('adminAiModels.price.suggestedEmbedding', { date: formatDate(s.asOf || MODEL_CATALOG_AS_OF, undefined, locale), price: formatUsd(s.embedding ?? null, locale) })
                : t('adminAiModels.price.suggested', { date: formatDate(s.asOf || MODEL_CATALOG_AS_OF, undefined, locale), input: formatUsd(s.input, locale), output: formatUsd(s.output, locale) })}
            </span>
            <Button size="sm" variant="outline" onClick={() => {
              if (embedding) setEmb(s.embedding ?? '');
              else { setInput(s.input); setOutput(s.output); setCached(s.cachedInput ?? ''); }
            }}>
              {t('adminAiModels.price.useSuggested')}
            </Button>
          </div>
        )}
        <div className="grid gap-3 sm:grid-cols-3">
          {embedding
            ? field('price-emb', t('adminAiModels.price.embedding'), emb, setEmb)
            : (
              <>
                {field('price-in', t('adminAiModels.price.input'), input, setInput)}
                {field('price-out', t('adminAiModels.price.output'), output, setOutput)}
                {field('price-cached', t('adminAiModels.price.cachedInput'), cached, setCached)}
              </>
            )}
        </div>
        {!embedding && previewIrr !== null && (
          <p className="text-xs text-muted-foreground" data-testid="price-preview">
            {t('adminAiModels.price.customerPreview', { perConversation: formatCustomer(customerAmount(previewIrr, overview), overview, locale) })}
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>{t('adminAiModels.price.cancel')}</Button>
          <Button onClick={() => publish.mutate()} disabled={publish.isPending}>
            {publish.isPending && <Loader2 className="me-1 h-3.5 w-3.5 animate-spin" />}
            {t('adminAiModels.price.publish')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function AddModelDialog({ overview, onClose }: { overview: AiModelsOverview; onClose: () => void }) {
  const { t } = useI18n();
  const refresh = useRefreshOverview();
  const usable = overview.providers.filter((p) => p.secretSet || p.keyOptional);
  const [provider, setProvider] = useState(usable[0]?.id ?? '');
  const [model, setModel] = useState('');
  const add = useMutation({
    mutationFn: async () => {
      const id = model.trim();
      const test = await aiModelsApi.testModel(provider, id);
      if (!test.ok) throw new Error(t('adminAiModels.providers.testFailed', { error: test.error ?? '' }));
      return aiModelsApi.saveModel(provider, id, { create: true });
    },
    onSuccess: async () => {
      await refresh();
      toast({ title: t('adminAiModels.models.added') });
      onClose();
    },
    onError: (err) => toast({ title: errorText(t, err, 'models'), variant: 'destructive' }),
  });
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('adminAiModels.models.addTitle')}</DialogTitle>
          <DialogDescription>{t('adminAiModels.models.addHint')}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1">
            <Label className="text-xs">{t('adminAiModels.models.addProvider')}</Label>
            <Select value={provider} onValueChange={setProvider}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                {usable.map((p) => <SelectItem key={p.id} value={p.id}><Latin className="font-sans">{p.label}</Latin></SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <Label htmlFor="add-model-id" className="text-xs">{t('adminAiModels.models.addModel')}</Label>
            <Input id="add-model-id" dir="ltr" value={model} onChange={(e) => setModel(e.target.value)} />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>{t('adminAiModels.price.cancel')}</Button>
          <Button onClick={() => add.mutate()} disabled={!provider || !model.trim() || add.isPending}>
            {add.isPending && <Loader2 className="me-1 h-3.5 w-3.5 animate-spin" />}
            {t('adminAiModels.models.add')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ModelRow({ row, overview, onEditPrice }: { row: AiModelRow; overview: AiModelsOverview; onEditPrice: () => void }) {
  const { t, locale } = useI18n();
  const refresh = useRefreshOverview();
  const toggle = useMutation({
    mutationFn: (patch: { selectable?: boolean; workspaceSelectable?: boolean }) => aiModelsApi.saveModel(row.provider, row.model, patch),
    onSuccess: () => refresh(),
    onError: (err) => toast({ title: errorText(t, err, 'models'), variant: 'destructive' }),
  });
  const test = useMutation({
    mutationFn: () => aiModelsApi.testModel(row.provider, row.model),
    onSuccess: (r) => {
      // A node in the description: the model id and the error stay Latin.
      if (r.ok) toast({ description: <TLatin text={(v) => t('adminAiModels.providers.testOk', { ...v, ms: r.latencyMs ?? 0 })} values={{ model: r.model }} /> });
      else toast({ description: <TLatin text={(v) => t('adminAiModels.providers.testFailed', v)} values={{ error: r.error ?? '' }} />, variant: 'destructive' });
    },
    onError: (err) => toast({ title: errorText(t, err), variant: 'destructive' }),
  });
  const caps = (['json', 'tools', 'reasoning'] as const).filter((c) => row.capabilities?.[c]);
  const providerLabel = overview.providers.find((p) => p.id === row.provider)?.label ?? row.provider;
  const customer = (v: number | null) => formatCustomer(v, overview, locale);
  const label = (c: string) => t(`adminAiModels.models.columns.${c}` as never);

  return (
    <tr className="border-t border-border/50 align-top max-md:first:border-t-0" data-model={`${row.provider}/${row.model}`}>
      <td className="p-2" data-primary="">
        <div className="min-w-0">
          <div className="text-sm text-foreground max-md:[overflow-wrap:anywhere]"><Latin>{row.model}</Latin></div>
          <div className="text-[11px] text-muted-foreground"><Latin className="font-sans">{providerLabel}</Latin>{row.displayName ? <> · <Latin className="font-sans">{row.displayName}</Latin></> : null}</div>
        </div>
      </td>
      <td className="p-2" data-label={label('status')}><StatusBadges row={row} /></td>
      <td className="p-2" data-label={label('capabilities')} data-card-hidden={caps.length ? undefined : ''}>
        <div className="flex flex-wrap gap-1 max-md:justify-end">
          {caps.map((c) => <Badge key={c} variant="secondary" className="h-5 text-[10px]">{t(`adminAiModels.models.caps.${c}` as never)}</Badge>)}
        </div>
      </td>
      <td className="p-2 text-xs" data-label={label('providerPrice')}>
        <span dir="ltr" data-latin-digits>
          {row.kind === 'embedding'
            ? formatUsd(row.price?.embedding ?? null, 'en')
            : row.price ? `${formatUsd(row.price.input, 'en')} · ${formatUsd(row.price.output, 'en')}` : <span className="text-amber-500">{t('adminAiModels.models.noPrice')}</span>}
        </span>
      </td>
      <td className="p-2 text-xs" data-label={label('customerPrice')}>
        {row.price && row.kind !== 'embedding'
          ? overview.priceComplete
            ? `${customer(row.customerPer1M.input)} · ${customer(row.customerPer1M.output)}`
            : <span className="text-amber-500">{t('adminAiModels.models.priceIncomplete')}</span>
          : '—'}
      </td>
      <td className="p-2 text-xs" data-testid="per-conversation" data-label={label('perConversation')}>
        {row.kind === 'embedding' ? '—' : row.perConversation.irr !== null ? customer(row.perConversation.customer) : '—'}
      </td>
      <td className="p-2" data-label={label('enabled')}>
        <Switch
          checked={row.selectable}
          disabled={toggle.isPending || (!row.selectable && (!row.priced || row.lifecycle === 'retired' || !overview.priceComplete))}
          onCheckedChange={(v) => toggle.mutate(v ? { selectable: true } : { selectable: false, workspaceSelectable: false })}
          aria-label={t('adminAiModels.models.columns.enabled')}
        />
      </td>
      <td className="p-2" data-label={label('workspaces')}>
        <Switch
          checked={row.workspaceSelectable}
          disabled={toggle.isPending || row.kind === 'embedding' || (!row.workspaceSelectable && (!row.selectable || !overview.priceComplete))}
          onCheckedChange={(v) => toggle.mutate({ workspaceSelectable: v })}
          aria-label={t('adminAiModels.models.columns.workspaces')}
        />
      </td>
      <td className="p-2 max-md:pt-1">
        <div className="flex flex-wrap gap-1">
          {row.kind !== 'embedding' && (
            <Button size="sm" variant="outline" className="h-7 px-2 text-xs" onClick={() => test.mutate()} disabled={test.isPending}>
              {test.isPending ? <Loader2 className="h-3 w-3 animate-spin" /> : <TestTube className="h-3 w-3" />}
              <span className="ms-1">{t('adminAiModels.models.test')}</span>
            </Button>
          )}
          <Button size="sm" variant="outline" className="h-7 px-2 text-xs" onClick={onEditPrice}>{t('adminAiModels.models.editPrice')}</Button>
          <Link to="/admin/finance?tab=ai" className="self-center text-[11px] text-primary underline-offset-2 hover:underline">{t('adminAiModels.models.history')}</Link>
        </div>
      </td>
    </tr>
  );
}

export function ModelsTab({ overview }: { overview: AiModelsOverview }) {
  const { t, locale } = useI18n();
  const refresh = useRefreshOverview();
  const [provider, setProvider] = useState('all');
  const [query, setQuery] = useState('');
  const [pricing, setPricing] = useState<AiModelRow | null>(null);
  const [adding, setAdding] = useState(false);

  const rows = useMemo(() => overview.models.filter((m) =>
    (provider === 'all' || m.provider === provider)
    && (!query.trim() || `${m.model} ${m.displayName ?? ''}`.toLowerCase().includes(query.trim().toLowerCase()))),
  [overview.models, provider, query]);

  const importSuggestions = useMutation({
    mutationFn: () => aiModelsApi.importSuggestions(provider === 'all' ? undefined : provider),
    onSuccess: async (r) => {
      await refresh();
      toast({ title: t('adminAiModels.models.imported', { count: r.added.length }) });
    },
    onError: (err) => toast({ title: errorText(t, err), variant: 'destructive' }),
  });

  const providersWithModels = overview.providers.filter((p) => overview.models.some((m) => m.provider === p.id));

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Select value={provider} onValueChange={setProvider}>
          <SelectTrigger className="h-8 w-full text-xs sm:w-44"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">{t('adminAiModels.models.filterAll')}</SelectItem>
            {providersWithModels.map((p) => <SelectItem key={p.id} value={p.id}><Latin className="font-sans">{p.label}</Latin></SelectItem>)}
          </SelectContent>
        </Select>
        <Input className="h-8 w-full text-xs sm:w-52" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('adminAiModels.models.search')} />
        <div className="flex w-full flex-wrap gap-2 sm:ms-auto sm:w-auto">
          <Button size="sm" variant="outline" onClick={() => importSuggestions.mutate()} disabled={importSuggestions.isPending}>
            <Download className="me-1 h-3.5 w-3.5" /> {t('adminAiModels.models.importSuggestions')}
          </Button>
          <Button size="sm" variant="outline" onClick={() => setAdding(true)}>
            <Plus className="me-1 h-3.5 w-3.5" /> {t('adminAiModels.models.addById')}
          </Button>
        </div>
      </div>
      <p className="text-[11px] text-muted-foreground">
        {t('adminAiModels.models.sortedNote')}{' '}
        {t(overview.profile.measured ? 'adminAiModels.models.profileMeasured' : 'adminAiModels.models.profileAssumed', {
          input: formatCount(overview.profile.input_tokens, locale), output: formatCount(overview.profile.output_tokens, locale),
        })}
      </p>
      {rows.length === 0 ? (
        <p className="py-6 text-center text-sm text-muted-foreground">{t('adminAiModels.models.empty')}</p>
      ) : (
        <div className="overflow-x-auto rounded-md border border-border/60">
          <table className="admin-table-cards w-full text-start md:min-w-[960px]">
            <thead className="bg-muted/40 text-[11px] text-muted-foreground">
              <tr>
                {(['model', 'status', 'capabilities', 'providerPrice', 'customerPrice', 'perConversation', 'enabled', 'workspaces', 'actions'] as const).map((c) => (
                  <th key={c} className="p-2 text-start font-medium">{t(`adminAiModels.models.columns.${c}` as never)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <ModelRow key={`${row.provider}/${row.model}`} row={row} overview={overview} onEditPrice={() => setPricing(row)} />
              ))}
            </tbody>
          </table>
        </div>
      )}
      {pricing && <PriceDialog row={pricing} overview={overview} onClose={() => setPricing(null)} />}
      {adding && <AddModelDialog overview={overview} onClose={() => setAdding(false)} />}
    </div>
  );
}
