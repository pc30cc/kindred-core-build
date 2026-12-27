/**
 * The two switches of docs/visitor-widget/P7.md: calls from the chat, and
 * showing a screen in a call. One card in two places, for they are one
 * workspace's settings of its chat widget: Widget → Behavior (WidgetCallsCard)
 * and the call center's own settings (CallCenterCallsCard, which reads and
 * saves them by itself, apart from that page's save bar).
 *
 * What the plan lacks is said once with the way to the plans; what is stored
 * of it stays visible and can be turned off. A plan that could not be read
 * locks nothing: the server decides.
 */
import { useId, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Info, MessageSquare, MonitorUp, PhoneCall, type LucideIcon } from 'lucide-react';
import { useTranslation } from '@/i18n';
import { LockedWidgetFeatures } from '@/components/app/widget/LockedWidgetFeatures';
import { ReadPending } from '@/components/common/ReadPending';
import { SkeletonCard } from '@/components/common/Skeletons';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Panel, SectionHeading } from '@/features/calls/callCenterUi';
import { useCallCenterSettings } from '@/hooks/useCallCenter';
import { useWorkspaceEffectiveEntitlements } from '@/hooks/useEntitlements';
import { toast } from '@/hooks/use-toast';
import { useUpdateWidgetSettings, useWidgetSettings } from '@/hooks/useWidgetSettings';
import { widgetSaveErrorMessage } from '@/hooks/useWidgetSettingsDraft';
import { useWorkspacePath } from '@/hooks/useWorkspace';
import { capabilityLabel } from '@/lib/capability-i18n';
import { cn } from '@/lib/utils';
import type { WidgetSettings } from '@/types/models';
import { CALL_SWITCHES, type CallPart } from '../../../shared/callScreenShare';

const PARTS = Object.keys(CALL_SWITCHES) as CallPart[];
const ICONS: Record<CallPart, LucideIcon> = { actions: MessageSquare, share: MonitorUp };
/** What each cannot be without in the plan, beside its own key (as the plan's own list says it: PlanFeatures). */
const NEEDS: Record<CallPart, string> = { actions: 'call_center', share: 'voice_video' };

/** Each page's own frame around a group of settings. */
type Look = 'widget' | 'callCenter';
function Frame({ look, children }: { look: Look; children: ReactNode }) {
  const { t } = useTranslation();
  if (look === 'callCenter') {
    return (
      <Panel className="space-y-4">
        <SectionHeading icon={PhoneCall} title={t('widgetCalls.title')} hint={t('widgetCalls.desc')} />
        <div className="divide-y divide-border/50">{children}</div>
      </Panel>
    );
  }
  return (
    <Card className="card-elevated">
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-base"><PhoneCall className="h-4 w-4 text-primary" aria-hidden />{t('widgetCalls.title')}</CardTitle>
        <CardDescription>{t('widgetCalls.desc')}</CardDescription>
      </CardHeader>
      <CardContent className="divide-y divide-border">{children}</CardContent>
    </Card>
  );
}

export function WidgetCallsCard({ workspaceId, settings, onSave, look = 'widget', className }: {
  workspaceId: string | undefined;
  /** As the server holds them. */
  settings: Partial<WidgetSettings>;
  /** Resolves false when it was refused, which it has told already. */
  onSave: (patch: Partial<WidgetSettings>) => Promise<boolean>;
  look?: Look;
  className?: string;
}) {
  const { t, dir, locale } = useTranslation();
  const wsPath = useWorkspacePath();
  const id = useId();
  const [saving, setSaving] = useState<CallPart | null>(null);
  const plan = useWorkspaceEffectiveEntitlements(workspaceId);
  const planned = (part: CallPart) => !plan.data || plan.data.features?.[CALL_SWITCHES[part].planKey]?.value === true;
  const stored = (part: CallPart) => settings[CALL_SWITCHES[part].column] === true;
  // Before migration 454 there is no column to save to.
  const ready = PARTS.every((part) => typeof settings[CALL_SWITCHES[part].column] === 'boolean');
  // The Super Admin's own switch for sharing, asked where it decides something.
  const { data: center } = useCallCenterSettings(ready && !plan.loading && planned('share') ? workspaceId : null);
  if (!workspaceId) return null;
  if (plan.loading) return <SkeletonCard lines={2} className={className} />;

  if (!ready) {
    // The page works as before; this part says it is on its way, where the plan has any of it.
    return PARTS.some(planned) ? (
      <Card className={cn('card-elevated', className)} dir={dir} data-calls-updating>
        <CardContent className="flex items-start gap-2 p-4 text-sm text-muted-foreground"><Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />{t('widgetCalls.updating')}</CardContent>
      </Card>
    ) : null;
  }

  const change = async (part: CallPart, on: boolean) => {
    setSaving(part);
    try {
      await onSave({ [CALL_SWITCHES[part].column]: on });
    } finally {
      setSaving(null);
    }
  };
  const note = (part: CallPart): ReactNode => {
    if (!planned(part)) return t('widgetCalls.lockedKept');
    if (plan.data && plan.data.modules?.[NEEDS[part]]?.value !== true) return t('widgetCalls.needsPlan', { feature: capabilityLabel(NEEDS[part], locale) });
    if (part === 'share') return center?.platform?.screen_share_enabled === false ? t('widgetCalls.platformOff') : null;
    return <>{t('widgetCalls.needsWidget')} <Link to={wsPath('/call-center/install')} className="text-primary hover:underline">{t('widgetCalls.install')}</Link></>;
  };
  const shown = PARTS.filter((part) => planned(part) || stored(part));

  return (
    <div dir={dir} className={cn('space-y-4 empty:hidden', className)} data-widget-calls>
      <LockedWidgetFeatures keys={PARTS.filter((part) => !planned(part)).map((part) => CALL_SWITCHES[part].planKey)} />
      {shown.length > 0 && (
        <Frame look={look}>
          {shown.map((part) => {
            const Icon = ICONS[part];
            const says = note(part);
            return (
              <div key={part} data-call-part={part} className="flex items-start justify-between gap-4 py-3 first:pt-0 last:pb-0">
                <div className="flex min-w-0 items-start gap-3">
                  <div className="shrink-0 rounded-lg bg-primary/10 p-2"><Icon className="h-4 w-4 text-primary" aria-hidden /></div>
                  <div className="min-w-0 space-y-0.5">
                    <Label htmlFor={`${id}-${part}`} className="text-sm">{t(`widgetCalls.${part}`)}</Label>
                    <div id={`${id}-${part}-says`} className="space-y-0.5 text-xs leading-relaxed text-muted-foreground">
                      <p>{t(`widgetCalls.${part}Hint`)}</p>
                      {says && <p data-calls-note className="font-medium text-foreground">{says}</p>}
                    </div>
                  </div>
                </div>
                <Switch
                  id={`${id}-${part}`} checked={stored(part)} disabled={saving !== null || (!stored(part) && !planned(part))} aria-describedby={`${id}-${part}-says`}
                  onCheckedChange={(on) => void change(part, on)}
                />
              </div>
            );
          })}
        </Frame>
      )}
    </div>
  );
}

export function CallCenterCallsCard({ workspaceId }: { workspaceId: string | undefined }) {
  const chat = useWidgetSettings(workspaceId);
  if (!chat.data) return <ReadPending query={chat} skeleton={<SkeletonCard lines={2} />} />;
  return <SavedHere workspaceId={workspaceId} settings={chat.data} readAgain={chat.refetch} />;
}

function SavedHere({ workspaceId, settings, readAgain }: { workspaceId: string | undefined; settings: WidgetSettings; readAgain: () => unknown }) {
  const { t } = useTranslation();
  const update = useUpdateWidgetSettings(workspaceId);
  const save = async (patch: Partial<WidgetSettings>) => {
    try {
      await update.mutateAsync(patch);
      toast({ title: t('callCenter.settingsPage.saved') });
      return true;
    } catch (err) {
      // The Widget page asks for the owner's number before it opens; this page does not.
      const phone = (err as { code?: string } | null)?.code === 'phone_verification_required';
      toast({
        title: t('widgetPage.save.failedTitle'),
        description: phone ? t('phoneVerification.errors.phone_verification_required') : widgetSaveErrorMessage(err, t),
        variant: 'destructive',
      });
      void readAgain();
      return false;
    }
  };
  return <WidgetCallsCard workspaceId={workspaceId} settings={settings} onSave={save} look="callCenter" />;
}
