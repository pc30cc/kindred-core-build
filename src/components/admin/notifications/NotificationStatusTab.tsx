/**
 * Transport health, the device fleet, and a real end-to-end test send.
 *
 * "Configured" only means credentials are loaded. The test send is the only
 * thing that proves the whole chain — credentials, Firebase project, APNs key,
 * entitlement, device token — actually rings a phone, so it sits right next to
 * the status rather than hidden in a diagnostics corner.
 */
import { useState, type ElementType, type ReactNode } from 'react';
import {
  CheckCircle2, Loader2, Send, Smartphone, XCircle, Power, Server, TabletSmartphone, Activity, BellOff, BellRing,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { StatTile, StatusPill, type TileTone } from '@/components/admin/AdminUi';
import { toast } from '@/hooks/use-toast';
import { useTranslation, type TranslationKey } from '@/i18n';
import {
  FieldGrid, SelectField, SwitchField,
} from '@/components/admin/settings/SettingsFields';
import { NotificationPanel, NotificationNote } from './NotificationPanel';
import {
  TEMPLATE_EVENT_TYPES, useDeviceFleet, useSendTestNotification, transportReady,
  type PushEventType, type PushPlatformSettings, type PushTestFailure, type TransportStatus,
} from '@/hooks/useAdminNotifications';

type FleetKey = 'enabled' | 'ios' | 'android' | 'activeLast7d' | 'denied';
const FLEET_ICON: Record<FleetKey, ElementType> = {
  enabled: BellRing, ios: Smartphone, android: TabletSmartphone, activeLast7d: Activity, denied: BellOff,
};
const FLEET_TONE: Record<FleetKey, TileTone> = {
  enabled: 'info', ios: 'neutral', android: 'success', activeLast7d: 'violet', denied: 'neutral',
};

function TransportRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3 py-2.5 text-sm">
      <span className="text-muted-foreground">{label}</span>
      <span className="min-w-0 max-w-full">{children}</span>
    </div>
  );
}

function LoadedPill({ loaded, missingTone }: { loaded: boolean; missingTone: 'neutral' | 'danger' }) {
  const { t } = useTranslation();
  return loaded
    ? <StatusPill tone="success" icon={CheckCircle2}>{t('admin.notifications.status.loaded')}</StatusPill>
    : <StatusPill tone={missingTone} icon={XCircle}>{t('admin.notifications.status.notLoaded')}</StatusPill>;
}

/** What Apple's and Google's codes for a device they did not deliver to mean. */
const FAILURE_REASONS = [
  ['gone', /unregistered|BadDeviceToken|ExpiredToken|NOT_FOUND|registration token/i],
  ['otherApp', /SENDER_ID_MISMATCH|DeviceTokenNotForTopic|TopicDisallowed|BadTopic/i],
  ['notConfigured', /not_configured/],
  ['credentials', /ProviderToken|no_access_token|THIRD_PARTY_AUTH_ERROR|PERMISSION_DENIED|UNAUTHENTICATED|invalid_grant/i],
  ['noAnswer', /timeout|timed out|abort|connect_failed|stream_error|UNAVAILABLE|ECONN|ENOTFOUND|fetch failed/i],
] as const;

function failureReason(failure: PushTestFailure) {
  return FAILURE_REASONS.find(([, codes]) => codes.test(failure.error ?? ''))?.[0] ?? 'other';
}

function platformName(platform: string, t: ReturnType<typeof useTranslation>['t']): string {
  return platform === 'ios' || platform === 'android' ? t(`admin.notifications.status.fleetStat.${platform}`) : platform;
}

export function NotificationStatusTab({
  transport,
  draft,
  set,
  active,
}: {
  transport: TransportStatus;
  draft: PushPlatformSettings;
  set: (patch: Partial<PushPlatformSettings>) => void;
  active: boolean;
}) {
  const { t } = useTranslation();
  const fleet = useDeviceFleet();
  const ready = transportReady(transport);
  const test = useSendTestNotification();
  const [eventType, setEventType] = useState<PushEventType>('new_message');
  const [locale, setLocale] = useState('en');
  const [preview, setPreview] = useState(true);

  const [failures, setFailures] = useState<PushTestFailure[]>([]);

  const runTest = async () => {
    setFailures([]);
    try {
      const result = await test.mutateAsync({ event_type: eventType, locale, preview });
      setFailures(result.failures ?? []);
      if (result.accepted > 0) {
        toast({
          title: t('admin.notifications.status.testSent'),
          description: t('admin.notifications.status.testSentDetail', {
            accepted: result.accepted,
            devices: result.devices,
          }),
        });
      } else {
        toast({
          title: t('admin.notifications.status.testFailed'),
          variant: 'destructive',
        });
      }
    } catch (e) {
      const message = e instanceof Error ? e.message : '';
      toast({
        title: t('admin.notifications.status.testFailed'),
        description:
          message === 'no_devices'
            ? t('admin.notifications.status.noDevices')
            : message === 'push_not_configured'
              ? t('admin.notifications.status.transportMissingHint')
              : message,
        variant: 'destructive',
      });
    }
  };

  const stats = [
    { key: 'enabled', value: fleet.data?.enabled ?? null },
    { key: 'ios', value: fleet.data?.ios ?? null },
    { key: 'android', value: fleet.data?.android ?? null },
    { key: 'activeLast7d', value: fleet.data?.activeLast7d ?? null },
    { key: 'denied', value: fleet.data?.denied ?? null },
  ] as const;

  return (
    <div className="space-y-4">
      <NotificationPanel
        icon={Power}
        tone={draft.push_enabled ? 'info' : 'warning'}
        heading={t('admin.notifications.status.masterSwitch')}
        caption={t('admin.notifications.status.masterSwitchHint')}
      >
        <SwitchField
          label={t('admin.notifications.status.pushEnabled')}
          hint={t('admin.notifications.status.pushEnabledHint')}
          checked={draft.push_enabled}
          onChange={(push_enabled) => set({ push_enabled })}
        />
      </NotificationPanel>

      <NotificationPanel
        icon={Server}
        tone={ready ? 'success' : 'danger'}
        heading={t('admin.notifications.status.transport')}
        caption={t('admin.notifications.status.transportHint')}
      >
        <div className="divide-y rounded-xl border">
          <TransportRow label={t('admin.notifications.status.credentials')}>
            <LoadedPill loaded={transport.configured} missingTone={ready ? 'neutral' : 'danger'} />
          </TransportRow>
          {transport.apns && (
            <TransportRow label={t('admin.notifications.status.apns')}>
              <LoadedPill loaded={transport.apns.configured} missingTone={ready ? 'neutral' : 'danger'} />
            </TransportRow>
          )}
          <TransportRow label={t('admin.notifications.status.firebaseProject')}>
            <bdi dir="ltr" data-latin-digits="" className="font-mono text-[12.5px] [overflow-wrap:anywhere]">{transport.projectId ?? '—'}</bdi>
          </TransportRow>
          <TransportRow label={t('admin.notifications.status.serviceAccount')}>
            <bdi dir="ltr" data-latin-digits="" className="font-mono text-[12.5px] [overflow-wrap:anywhere]">{transport.clientEmailMasked ?? '—'}</bdi>
          </TransportRow>
        </div>
        {!ready && (
          <NotificationNote tone="danger">{t('admin.notifications.status.transportMissingHint')}</NotificationNote>
        )}
      </NotificationPanel>

      <NotificationPanel
        icon={Smartphone}
        tone="sky"
        heading={t('admin.notifications.status.fleet')}
        caption={t('admin.notifications.status.fleetHint')}
      >
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-5">
          {stats.map((stat) => (
            <StatTile
              key={stat.key}
              icon={FLEET_ICON[stat.key]}
              tone={stat.key === 'denied' && (stat.value ?? 0) > 0 ? 'warning' : FLEET_TONE[stat.key]}
              loading={fleet.isLoading}
              label={t(`admin.notifications.status.fleetStat.${stat.key}` as TranslationKey)}
              value={stat.value ?? '—'}
              className="shadow-none"
            />
          ))}
        </div>
      </NotificationPanel>

      <NotificationPanel
        icon={Send}
        tone="violet"
        heading={t('admin.notifications.status.testTitle')}
        caption={t('admin.notifications.status.testHint')}
      >
        <FieldGrid cols={3}>
          <SelectField
            label={t('admin.notifications.status.testEvent')}
            value={eventType}
            onChange={(value) => setEventType(value as PushEventType)}
            options={TEMPLATE_EVENT_TYPES.map((value) => ({
              value,
              label: t(`admin.notifications.events.${value}` as TranslationKey),
            }))}
          />
          <SelectField
            label={t('admin.notifications.status.testLocale')}
            value={locale}
            onChange={setLocale}
            options={[
              { value: 'en', label: t('admin.brandingPage.languages.en') },
              { value: 'fa', label: t('admin.brandingPage.languages.fa') },
              { value: 'tr', label: t('admin.brandingPage.languages.tr') },
            ]}
          />
          <SelectField
            label={t('admin.notifications.status.testPreview')}
            value={preview ? 'on' : 'off'}
            onChange={(value) => setPreview(value === 'on')}
            options={[
              { value: 'on', label: t('admin.notifications.status.previewOn') },
              { value: 'off', label: t('admin.notifications.status.previewOff') },
            ]}
          />
        </FieldGrid>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <Button className="shrink-0" onClick={runTest} disabled={test.isPending || !ready || !active}>
            {test.isPending && <Loader2 className="me-2 h-4 w-4 animate-spin" />}
            {t('admin.notifications.status.sendTest')}
          </Button>
          <p className="text-xs text-muted-foreground">
            {t('admin.notifications.status.testTargetHint')}
          </p>
        </div>
        {failures.length > 0 && (
          <div role="status" className="space-y-1.5 text-xs">
            <p className="font-medium text-foreground">{t('admin.notifications.status.testFailures.intro')}</p>
            <ul className="space-y-1.5">
              {failures.map((failure, i) => (
                <li key={i} className="flex items-start gap-1.5 text-destructive">
                  <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span className="min-w-0">
                    <span className="font-medium">{platformName(failure.platform, t)}</span>
                    {': '}
                    {t(`admin.notifications.status.testFailures.${failureReason(failure)}`)}
                    {(failure.error || !!failure.status) && (
                      <>
                        {' '}
                        <bdi dir="ltr" data-latin-digits="" className="font-mono text-[11px] text-muted-foreground [overflow-wrap:anywhere]">
                          {[failure.status || null, failure.error].filter(Boolean).join(' · ')}
                        </bdi>
                      </>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </NotificationPanel>
    </div>
  );
}
