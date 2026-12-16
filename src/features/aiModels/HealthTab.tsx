/**
 * Health tab: each model's (or whole provider's) remembered state, when its
 * cooldown ends, its last error (redacted on the server) and last success,
 * with Clear. A dead mark lasts 6 h unless cleared here.
 */
import { useMutation } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { toast } from '@/hooks/use-toast';
import { useI18n } from '@/i18n';
import { formatDateTime } from '@/lib/date';
import { aiModelsApi, type AiHealthRow, type AiModelsOverview } from '@/lib/aiModelsApi';
import { Latin } from './shared';
import { errorText, useRefreshOverview } from './logic';

function HealthLine({ row, label }: { row: AiHealthRow; label: string }) {
  const { t, locale } = useI18n();
  const refresh = useRefreshOverview();
  const clear = useMutation({
    mutationFn: () => aiModelsApi.clearHealth(row.provider, row.model),
    onSuccess: async () => {
      await refresh();
      toast({ title: t('adminAiModels.health.cleared') });
    },
    onError: (err) => toast({ title: errorText(t, err), variant: 'destructive' }),
  });
  const when = (v: string | null) => (v ? formatDateTime(v, undefined, locale) : '—');
  const tone = row.state === 'dead' ? 'text-destructive' : row.state === 'cooling' ? 'text-amber-500' : 'text-emerald-500';
  return (
    <tr className="border-t border-border/50 align-top" data-health={`${row.provider}/${row.model}`}>
      <td className="p-2 text-xs"><Latin className="font-sans">{label}</Latin></td>
      <td className="p-2 text-xs">{row.model === '*' ? t('adminAiModels.health.wholeProvider') : <Latin>{row.model}</Latin>}</td>
      <td className="p-2"><Badge variant="outline" className={`h-5 text-[10px] ${tone}`}>{t(`adminAiModels.health.states.${row.state}` as never)}</Badge></td>
      <td className="p-2 text-xs">{when(row.cooldownUntil)}</td>
      <td className="max-w-xs p-2 text-xs text-muted-foreground"><span dir="ltr" className="break-words">{row.lastError ?? '—'}</span></td>
      <td className="p-2 text-xs">{when(row.lastSuccessAt)}</td>
      <td className="p-2">
        {row.state !== 'ok' && (
          <Button size="sm" variant="outline" className="h-7 px-2 text-xs" onClick={() => clear.mutate()} disabled={clear.isPending}>
            {clear.isPending && <Loader2 className="me-1 h-3 w-3 animate-spin" />}
            {t('adminAiModels.health.clear')}
          </Button>
        )}
      </td>
    </tr>
  );
}

export function HealthTab({ overview }: { overview: AiModelsOverview }) {
  const { t } = useI18n();
  const rows = [...overview.health].sort((a, b) => (a.state === b.state ? 0 : a.state === 'dead' ? -1 : b.state === 'dead' ? 1 : a.state === 'cooling' ? -1 : 1));
  const unhealthy = rows.filter((r) => r.state !== 'ok');
  if (!unhealthy.length && !rows.length) return <p className="py-6 text-center text-sm text-muted-foreground">{t('adminAiModels.health.empty')}</p>;
  const label = (provider: string) => overview.providers.find((p) => p.id === provider)?.label ?? provider;
  return (
    <div className="space-y-2">
      {!unhealthy.length && <p className="text-sm text-muted-foreground">{t('adminAiModels.health.empty')}</p>}
      <div className="overflow-x-auto rounded-md border border-border/60">
        <table className="w-full min-w-[720px] text-start">
          <thead className="bg-muted/40 text-[11px] text-muted-foreground">
            <tr>
              {(['provider', 'model', 'state', 'until', 'lastError', 'lastSuccess'] as const).map((c) => (
                <th key={c} className="p-2 text-start font-medium">{t(`adminAiModels.health.${c}` as never)}</th>
              ))}
              <th />
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => <HealthLine key={`${r.provider}/${r.model}`} row={r} label={label(r.provider)} />)}
          </tbody>
        </table>
      </div>
    </div>
  );
}
