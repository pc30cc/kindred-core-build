/**
 * The switches for what the assistant may read in a store, each with one
 * sentence about what a visitor can ask then. What the plan does not have is
 * shown as such, not left out.
 */
import { useId } from 'react';
import { Lock } from 'lucide-react';
import { Switch } from '@/components/ui/switch';
import { StatusChip } from '@/features/calls/callCenterUi';
import { useTranslation, type TranslationKey } from '@/i18n';
import { cn } from '@/lib/utils';
import type { StoreFeatures, StoreProvider } from './api';
import { allow, isAllowed, isInPlan, STORE_PERMISSIONS, type Permissions } from './permissions';

export function PermissionList({ provider, permissions, features, disabled = false, onChange, className }: {
  provider: StoreProvider;
  permissions: Permissions;
  features: StoreFeatures;
  disabled?: boolean;
  onChange: (permissions: Permissions) => void;
  className?: string;
}) {
  const { t } = useTranslation();
  const id = useId();
  const rows = STORE_PERMISSIONS[provider];
  const works = (key: string) => rows.some((row) => row.key === key && isInPlan(row, features) && isAllowed(row, permissions));

  return (
    <div className={cn('grid gap-x-10 gap-y-5 sm:grid-cols-2', className)}>
      {rows.map((row) => {
        const inPlan = isInPlan(row, features);
        const usable = inPlan && (!row.needs || works(row.needs));
        const hint = `${id}-${row.key}`;
        return (
          <div key={row.key}>
            <label className="flex items-center justify-between gap-4 text-sm font-medium leading-snug text-foreground">
              {t(`plugins.${provider}.permissions.${row.key}` as TranslationKey)}
              <Switch
                checked={usable && isAllowed(row, permissions)}
                disabled={disabled || !usable}
                aria-describedby={hint}
                onCheckedChange={(allowed) => onChange(allow(row, permissions, allowed))}
              />
            </label>
            <div id={hint} className="mt-1 space-y-1.5 pe-14">
              <p className="text-xs leading-relaxed text-muted-foreground">{t(`plugins.${provider}.permissions.${row.key}Hint` as TranslationKey)}</p>
              {!inPlan && <StatusChip icon={Lock}>{t('plugins.state.locked')}</StatusChip>}
            </div>
          </div>
        );
      })}
    </div>
  );
}
