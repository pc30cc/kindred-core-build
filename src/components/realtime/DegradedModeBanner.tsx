/**
 * Phase 6C / 7.6 — Lightweight, non-blocking banner shown to operators
 * when the platform is in degraded / force-polling mode OR when an
 * enforcement action is currently active. Pure presentation — never
 * blocks any feature, never opens a modal.
 */
import { useActiveWorkspace } from '@/hooks/useWorkspace';
import { useEffectivePolicy } from '@/hooks/useEffectivePolicy';
import { useTranslation, type TranslationKey } from '@/i18n';
import { Activity } from 'lucide-react';

export default function DegradedModeBanner() {
  const { t } = useTranslation();
  const { workspace } = useActiveWorkspace();
  const policy = useEffectivePolicy(workspace?.id);

  // Highest-priority message wins so we never show two banners at once.
  // Order matches enforcement priority (force_polling > degraded > load
  // shedding > priority-only > intake throttle).
  let label: TranslationKey | null = null;
  if (policy.force_polling) {
    label = 'systemBanner.liveLimited';
  } else if (policy.degraded_mode) {
    label = 'systemBanner.degraded';
  } else if (policy.operator_load_shedding) {
    label = 'systemBanner.highLoad';
  } else if (policy.priority_only_mode) {
    label = 'systemBanner.priorityOnly';
  } else if (policy.throttle_new_conversations) {
    label = 'systemBanner.intakeLimited';
  } else if (policy.slow_mode_messages) {
    label = 'systemBanner.slowMode';
  }

  if (!label) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="bg-warning/10 border-b border-warning/30 px-4 py-2 flex items-center justify-center gap-2 text-xs text-warning-foreground"
    >
      <Activity className="h-3.5 w-3.5 text-warning shrink-0" aria-hidden="true" />
      <span className="font-medium text-foreground/80">{t(label)}</span>
    </div>
  );
}