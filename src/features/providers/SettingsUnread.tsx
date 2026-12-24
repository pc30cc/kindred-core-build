/**
 * What a provider screen shows while its saved settings are not known: still
 * being read, or the read failed. Never "not configured", and never an empty
 * form, which a save would put in the place of what is stored.
 */
import { AlertTriangle, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/i18n';
import { cn } from '@/lib/utils';

export function SettingsUnread({ failed, retrying = false, onRetry }: {
  failed: boolean;
  retrying?: boolean;
  onRetry: () => void;
}) {
  const { t } = useI18n();
  if (!failed) {
    return (
      <div className="flex justify-center py-8" role="status" aria-busy="true">
        <RefreshCw className="h-4 w-4 animate-spin text-muted-foreground" />
      </div>
    );
  }
  return (
    <div role="alert" className="flex flex-wrap items-center gap-3 rounded-lg border border-destructive/30 bg-destructive/5 p-3">
      <AlertTriangle className="h-4 w-4 text-destructive shrink-0" />
      <p className="text-xs text-muted-foreground flex-1 min-w-[12rem]">
        {t('adminProviders.panel.settingsLoadFailed')}
      </p>
      <Button type="button" variant="outline" size="sm" onClick={onRetry} disabled={retrying}>
        <RefreshCw className={cn('h-3.5 w-3.5 me-1.5', retrying && 'animate-spin')} />
        {t('adminProviders.panel.retry')}
      </Button>
    </div>
  );
}
