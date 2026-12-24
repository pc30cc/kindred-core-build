/**
 * Platform defaults.
 *
 * These apply ONLY to an operator who has never saved their own notification
 * preferences — a personal setting always wins. The hint on every field says
 * so, because "default" that silently overrode a user's choice would be a
 * privacy problem, not a convenience.
 */
import { SlidersHorizontal, Moon, Gauge } from 'lucide-react';
import { useTranslation, type TranslationKey } from '@/i18n';
import {
  FieldGrid, SelectField, SwitchField, TextField,
} from '@/components/admin/settings/SettingsFields';
import { NotificationPanel, NotificationNote } from './NotificationPanel';
import { isValidTimeZone } from '@/lib/timeZones';
import type { PushPlatformSettings, PushScope } from '@/hooks/useAdminNotifications';

export function NotificationPolicyTab({
  draft,
  set,
}: {
  draft: PushPlatformSettings;
  set: (patch: Partial<PushPlatformSettings>) => void;
}) {
  const { t } = useTranslation();
  const zone = draft.default_quiet_hours_timezone?.trim();
  const unknownZone = !!zone && !isValidTimeZone(zone);

  return (
    <div className="space-y-4">
      <NotificationPanel
        icon={SlidersHorizontal}
        heading={t('admin.notifications.policy.title')}
        caption={t('admin.notifications.policy.caption')}
      >
        <FieldGrid>
          <SelectField
            label={t('admin.notifications.policy.scope')}
            hint={t('admin.notifications.policy.scopeHint')}
            value={draft.default_scope}
            onChange={(value) => set({ default_scope: value as PushScope })}
            options={(['all', 'assigned', 'mentions', 'none'] as PushScope[]).map((value) => ({
              value,
              label: t(`admin.notifications.policy.scopeOption.${value}` as TranslationKey),
            }))}
          />
          <SwitchField
            label={t('admin.notifications.policy.preview')}
            hint={t('admin.notifications.policy.previewHint')}
            checked={draft.default_preview}
            onChange={(default_preview) => set({ default_preview })}
          />
          <SwitchField
            label={t('admin.notifications.policy.internalNotes')}
            hint={t('admin.notifications.policy.internalNotesHint')}
            checked={draft.default_internal_notes}
            onChange={(default_internal_notes) => set({ default_internal_notes })}
          />
          <SwitchField
            label={t('admin.notifications.policy.sound')}
            hint={t('admin.notifications.policy.soundHint')}
            checked={draft.default_sound}
            onChange={(default_sound) => set({ default_sound })}
          />
        </FieldGrid>
      </NotificationPanel>

      <NotificationPanel
        icon={Moon}
        heading={t('admin.notifications.policy.quietHours')}
        caption={t('admin.notifications.policy.quietHoursHint')}
      >
        <SwitchField
          label={t('admin.notifications.policy.quietEnabled')}
          hint={t('admin.notifications.policy.quietEnabledHint')}
          checked={draft.default_quiet_hours_enabled}
          onChange={(default_quiet_hours_enabled) => set({ default_quiet_hours_enabled })}
        />
        <FieldGrid cols={3}>
          <TextField
            label={t('admin.notifications.policy.quietStart')}
            value={draft.default_quiet_hours_start}
            dir="ltr"
            type="time"
            onChange={(default_quiet_hours_start) => set({ default_quiet_hours_start })}
          />
          <TextField
            label={t('admin.notifications.policy.quietEnd')}
            value={draft.default_quiet_hours_end}
            dir="ltr"
            type="time"
            onChange={(default_quiet_hours_end) => set({ default_quiet_hours_end })}
          />
          <TextField
            label={t('admin.notifications.policy.quietTimezone')}
            hint={t(unknownZone ? 'admin.notifications.policy.quietTimezoneUnknown' : 'admin.notifications.policy.quietTimezoneHint')}
            invalid={unknownZone}
            value={draft.default_quiet_hours_timezone ?? ''}
            dir="ltr"
            onChange={(value) => set({ default_quiet_hours_timezone: value || null })}
          />
        </FieldGrid>
        <SwitchField
          label={t('admin.notifications.policy.mentionBypass')}
          hint={t('admin.notifications.policy.mentionBypassHint')}
          checked={draft.mention_bypasses_quiet_hours}
          onChange={(mention_bypasses_quiet_hours) => set({ mention_bypasses_quiet_hours })}
        />
        <NotificationNote>
          {t('admin.notifications.policy.quietWrapNote')}
        </NotificationNote>
      </NotificationPanel>

      <NotificationPanel
        icon={Gauge}
        heading={t('admin.notifications.policy.guardrails')}
        caption={t('admin.notifications.policy.guardrailsHint')}
      >
        <FieldGrid>
          <TextField
            label={t('admin.notifications.policy.throttle')}
            hint={t('admin.notifications.policy.throttleHint')}
            value={String(draft.throttle_per_user_per_minute)}
            dir="ltr"
            type="number"
            onChange={(value) =>
              set({ throttle_per_user_per_minute: Math.min(600, Math.max(1, Number(value) || 1)) })
            }
          />
        </FieldGrid>
      </NotificationPanel>
    </div>
  );
}
