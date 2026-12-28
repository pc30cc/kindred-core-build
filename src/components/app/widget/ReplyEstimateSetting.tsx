/**
 * Widget → Appearance, under the reply-time note: show the reply time measured
 * from the workspace's own conversations (shared/replyEstimate.ts), off by
 * default. The line says what visitors would read now and from how many
 * conversations, or why nothing is said. The owner's own text (and a hidden
 * line) always wins.
 */
import { useTranslation } from '@/i18n';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import type { WidgetReplyEstimate } from '@/hooks/useWidgetFirstImpression';
import { REPLY_ESTIMATE } from '../../../../shared/replyEstimate';

export interface ReplyEstimateSettingProps {
  enabled: boolean;
  /** The plan includes the reply-time note (widget_reply_time_text). */
  allowed: boolean;
  /** The owner's own note: null none, '' hidden. */
  ownText: string | null | undefined;
  estimate: WidgetReplyEstimate | undefined;
  /** The figures could not be read. */
  failed: boolean;
  onChange: (enabled: boolean) => void;
}

export function ReplyEstimateSetting({ enabled, allowed, ownText, estimate, failed, onChange }: ReplyEstimateSettingProps) {
  const { t } = useTranslation();
  const now = (): string => {
    if (ownText === '') return t('replyEstimate.hidden');
    if (ownText) return t('replyEstimate.ownText');
    if (!estimate) return failed ? t('replyEstimate.unavailable') : t('replyEstimate.loading');
    const { sample, minSample, minutes, reason } = estimate;
    if (reason === 'too_few') return t('replyEstimate.tooFew', { sample, min: minSample });
    if (reason === 'too_slow') return t('replyEstimate.tooSlow', { sample });
    if (reason !== 'ok' || !minutes) return t('replyEstimate.unavailable');
    return minutes >= 60 ? t('replyEstimate.nowHour', { sample }) : t('replyEstimate.now', { minutes, sample });
  };
  return (
    <div className="flex items-start justify-between gap-3 rounded-lg border border-border/70 p-3" data-reply-estimate={estimate?.reason ?? (failed ? 'unavailable' : 'loading')}>
      <div className="space-y-1">
        <Label htmlFor="widget-reply-estimate" className="text-xs font-medium">{t('replyEstimate.label')}</Label>
        <p className="text-[11px] text-muted-foreground">{t('replyEstimate.hint', { days: estimate?.windowDays ?? REPLY_ESTIMATE.windowDays })}</p>
        {allowed && <p className="text-[11px]" data-reply-estimate-now>{now()}</p>}
      </div>
      <Switch id="widget-reply-estimate" checked={allowed && enabled} disabled={!allowed} onCheckedChange={onChange} />
    </div>
  );
}
