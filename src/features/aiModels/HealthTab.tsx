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
import { effectiveHealthState, errorText, useRefreshOverview } from './logic';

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
  const state = effectiveHealthState(row);
  const col = (c: string) => t(`adminAiModels.health.${c}` as never);
  const tone = state === 'dead' ? 'text-destructive' : state === 'cooling' ? 'text-amber-500' : 'text-emerald-500';
  return (
    <tr className="border-t border-border/50 align-top max-md:first:border-t-0" data-health={`${row.provider}/${row.model}`}>
      <td className="p-2 text-xs" data-label={col('provider')}><Latin className="font-sans">{label}</Latin></td>
      <td className="p-2 text-xs max-md:text-sm max-md:font-medium" data-primary="">
        <span className="max-md:[overflow-wrap:anywhere]">{row.model === '*' ? t('adminAiModels.health.wholeProvider') : <Latin>{row.model}</Latin>}</span>
      </td>
      <td className="p-2" data-label={col('state')}><Badge variant="outline" className={`h-5 whitespace-nowrap text-[10px] ${tone}`} data-state={state}>
        {state === 'expired' ? t('adminAiModels.health.expired') : t(`adminAiModels.health.states.${state}` as never)}
      </Badge></td>
      <td className="p-2 text-xs" data-label={col('until')}>{when(row.cooldownUntil)}</td>
      <td className="max-w-xs p-2 text-xs text-muted-foreground" data-label={col('lastError')}>
        <span dir="ltr" data-latin-digits className="min-w-0 break-words">{row.lastError ?? '—'}</span>
      </td>
      <td className="p-2 text-xs" data-label={col('lastSuccess')}>{when(row.lastSuccessAt)}</td>
      <td className="p-2 max-md:pt-1">
        {(state === 'dead' || state === 'cooling') && (
          <Button size="sm" variant="outline" className="h-7 px-2 text-xs" onClick={() => clear.mutate()} disabled={clear.isPending}>
            {clear.isPending && <Loader2 className="me-1 h-3 w-3 animate-spin" />}
            {t('adminAiModels.health.clear')}
          </Button>
        )}
      </td>
    </tr>
  );
}

const RANK = { dead: 0, cooling: 1, expired: 2, ok: 3 } as const;

export function HealthTab({ overview }: { overview: AiModelsOverview }) {
  const { t } = useI18n();
  const now = Date.now();
  const rows = [...overview.health].sort((a, b) => RANK[effectiveHealthState(a, now)] - RANK[effectiveHealthState(b, now)]);
  const unhealthy = rows.filter((r) => { const s = effectiveHealthState(r, now); return s === 'dead' || s === 'cooling'; });
  if (!unhealthy.length && !rows.length) return <p className="py-6 text-center text-sm text-muted-foreground">{t('adminAiModels.health.empty')}</p>;
  const label = (provider: string) => overview.providers.find((p) => p.id === provider)?.label ?? provider;
  return (
    <div className="space-y-2">
      {!unhealthy.length && <p className="text-sm text-muted-foreground">{t('adminAiModels.health.empty')}</p>}
      <div className="overflow-x-auto rounded-md border border-border/60">
        <table className="admin-table-cards w-full text-start md:min-w-[720px]">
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
