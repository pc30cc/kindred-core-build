/**
 * The Super Admin dashboard's AI banner (owner decision 8): a model the
 * provider refused, a rejected key or an empty quota, each with the provider
 * and model and a link to Super Admin → Providers → AI. Nothing when all is
 * well, while loading, or when the read fails (the dashboard never breaks on
 * it). The same events are mailed to the platform admins, at most once per
 * 6 h (server/services/ai/healthAlerts.ts).
 */
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { AlertTriangle } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { useI18n } from '@/i18n';
import { aiModelsApi } from '@/lib/aiModelsApi';
import { Latin } from './shared';

export function AiHealthBanner() {
  const { t } = useI18n();
  const q = useQuery({ queryKey: ['admin-ai-alerts'], queryFn: aiModelsApi.alerts, refetchInterval: 60_000, retry: false });
  const alerts = q.data?.alerts ?? [];
  if (!alerts.length) return null;
  return (
    <Alert variant="destructive" data-testid="ai-health-banner">
      <AlertTriangle className="h-4 w-4" />
      <AlertDescription className="space-y-1 text-sm">
        <p className="font-medium">{t('adminAiModels.alerts.title')}</p>
        <ul className="space-y-0.5">
          {alerts.map((a) => (
            <li key={`${a.provider}/${a.model}`} data-alert={a.kind}>
              {t(`adminAiModels.alerts.${a.kind}` as never)}{' '}
              <Latin>{a.model === '*' ? a.provider : `${a.provider}/${a.model}`}</Latin>
              {a.inChain && <span className="ms-1 text-xs">({t('adminAiModels.alerts.inChain')})</span>}
            </li>
          ))}
        </ul>
        <Link to="/admin/providers?type=ai" className="inline-block text-xs font-medium underline underline-offset-2">
          {t('adminAiModels.alerts.open')}
        </Link>
      </AlertDescription>
    </Alert>
  );
}
