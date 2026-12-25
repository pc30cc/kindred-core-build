/**
 * The switches for what the assistant may read in a store, each with one
 * sentence about what a visitor can ask then. What the plan does not have is
 * shown as such, not left out, and a switch that is on but works only in part
 * says so.
 */
import { useId } from 'react';
import { Lock } from 'lucide-react';
import { Switch } from '@/components/ui/switch';
import { StatusChip } from '@/features/calls/callCenterUi';
import { useTranslation, type TranslationKey } from '@/i18n';
import { cn } from '@/lib/utils';
import type { StoreFeatures, StoreProvider } from './api';
import { allow, isAllowed, isInPlan, missingPart, STORE_PERMISSIONS, type Permissions } from './permissions';

export function PermissionList({ provider, permissions, features, disabled = false, onChange, className }: {
  provider: StoreProvider;
  permissions: Permissions;
  features: StoreFeatures;
  disabled?: boolean;
  /** The set as it is with the switch pressed, and the keys that switch set. */
  onChange: (permissions: Permissions, pressed: Permissions) => void;
  className?: string;
}) {
  const { t } = useTranslation();
  const id = useId();
  const rows = STORE_PERMISSIONS[provider];
  const works = (key: string) => rows.some((row) => row.key === key && isInPlan(row, features) && isAllowed(row, permissions, features));

  return (
    <div className={cn('grid gap-x-10 gap-y-5 sm:grid-cols-2', className)}>
      {rows.map((row) => {
        const inPlan = isInPlan(row, features);
        const usable = inPlan && (!row.needs || works(row.needs));
        const checked = usable && isAllowed(row, permissions, features);
        const missing = checked ? missingPart(row, permissions, features) : null;
        const hint = `${id}-${row.key}`;
        return (
          <div key={row.key}>
            <label className="flex items-center justify-between gap-4 text-sm font-medium leading-snug text-foreground">
              {t(`plugins.${provider}.permissions.${row.key}` as TranslationKey)}
              <Switch
                checked={checked}
                disabled={disabled || !usable}
                aria-describedby={hint}
                onCheckedChange={(allowed) => onChange(allow(row, permissions, allowed), allow(row, {}, allowed))}
              />
            </label>
            <div id={hint} className="mt-1 space-y-1.5 pe-14">
              <p className="text-xs leading-relaxed text-muted-foreground">{t(`plugins.${provider}.permissions.${row.key}Hint` as TranslationKey)}</p>
              {missing && (
                <p className="text-xs leading-relaxed text-foreground">
                  {t(`plugins.stores.permissions.partly.${missing.part}`)} {t(`plugins.stores.permissions.partly.${missing.inPlan ? 'switchAgain' : 'notInPlan'}`)}
                </p>
              )}
              {!inPlan && <StatusChip icon={Lock}>{t('plugins.state.locked')}</StatusChip>}
            </div>
          </div>
        );
      })}
    </div>
  );
}
