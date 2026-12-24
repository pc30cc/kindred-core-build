/**
 * Runtime tuning for the desktop app: realtime, the polling that covers for
 * it, and feature switches. Read by the app from GET /api/platform/desktop-app
 * on launch, so a change here needs no new build.
 */
import { Radio, PhoneCall, LayoutGrid } from 'lucide-react';
import { useTranslation } from '@/i18n';
import {
  SettingsSection, FieldGrid, TextField, SwitchField,
} from '@/components/admin/settings/SettingsFields';
import type { DesktopAppSettings } from '@/hooks/useDesktopApp';
import { desktopProblems, useProblemWords } from '@/components/admin/settings/appProblems';

export function DesktopBehaviourTab({
  draft,
  set,
}: {
  draft: DesktopAppSettings;
  set: (patch: Partial<DesktopAppSettings>) => void;
}) {
  const { t } = useTranslation();
  const words = useProblemWords(desktopProblems(draft));

  return (
    <div className="space-y-4">
      <SettingsSection
        icon={Radio}
        heading={t('admin.desktopApp.behaviour.realtimeTitle')}
        caption={t('admin.desktopApp.behaviour.realtimeCaption')}
      >
        <SwitchField
          label={t('admin.desktopApp.behaviour.realtime')}
          hint={t('admin.desktopApp.behaviour.realtimeHint')}
          checked={draft.realtime_enabled}
          onChange={(realtime_enabled) => set({ realtime_enabled })}
        />
        <FieldGrid>
          <TextField
            type="number"
            label={t('admin.desktopApp.behaviour.pollInterval')}
            hint={t('admin.desktopApp.behaviour.pollIntervalHint')}
            value={String(draft.poll_interval_seconds)}
            dir="ltr"
            invalid={words('poll_interval_seconds')}
            onChange={(value) => set({ poll_interval_seconds: Number(value) || 0 })}
          />
          <TextField
            type="number"
            label={t('admin.desktopApp.behaviour.pollIntervalRealtime')}
            hint={t('admin.desktopApp.behaviour.pollIntervalRealtimeHint')}
            value={String(draft.poll_interval_realtime_seconds)}
            dir="ltr"
            disabled={!draft.realtime_enabled}
            invalid={words('poll_interval_realtime_seconds')}
            onChange={(value) => set({ poll_interval_realtime_seconds: Number(value) || 0 })}
          />
        </FieldGrid>
      </SettingsSection>

      <SettingsSection
        icon={PhoneCall}
        heading={t('admin.desktopApp.behaviour.featuresTitle')}
        caption={t('admin.desktopApp.behaviour.featuresCaption')}
      >
        <SwitchField
          label={t('admin.desktopApp.behaviour.calls')}
          hint={t('admin.desktopApp.behaviour.callsHint')}
          checked={draft.calls_enabled}
          onChange={(calls_enabled) => set({ calls_enabled })}
        />
        <SwitchField
          label={t('admin.desktopApp.behaviour.storageSettings')}
          hint={t('admin.desktopApp.behaviour.storageSettingsHint')}
          checked={draft.storage_settings_visible}
          onChange={(storage_settings_visible) => set({ storage_settings_visible })}
        />
      </SettingsSection>

      <SettingsSection
        icon={LayoutGrid}
        heading={t('admin.desktopApp.behaviour.sectionsTitle')}
        caption={t('admin.desktopApp.behaviour.sectionsCaption')}
      >
        <SwitchField
          label={t('admin.desktopApp.behaviour.contacts')}
          hint={t('admin.desktopApp.behaviour.contactsHint')}
          checked={draft.contacts_enabled}
          onChange={(contacts_enabled) => set({ contacts_enabled })}
        />
        <SwitchField
          label={t('admin.desktopApp.behaviour.visitors')}
          hint={t('admin.desktopApp.behaviour.visitorsHint')}
          checked={draft.visitors_enabled}
          onChange={(visitors_enabled) => set({ visitors_enabled })}
        />
        <SwitchField
          label={t('admin.desktopApp.behaviour.analytics')}
          hint={t('admin.desktopApp.behaviour.analyticsHint')}
          checked={draft.analytics_enabled}
          onChange={(analytics_enabled) => set({ analytics_enabled })}
        />
        <SwitchField
          label={t('admin.desktopApp.behaviour.callCenter')}
          hint={t('admin.desktopApp.behaviour.callCenterHint')}
          checked={draft.call_center_enabled}
          onChange={(call_center_enabled) => set({ call_center_enabled })}
        />
      </SettingsSection>
    </div>
  );
}
