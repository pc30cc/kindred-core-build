/**
 * Super Admin's quick search: ⌘K (Ctrl+K) or the search box opens it, and
 * typing finds any page of adminNav.ts by its name in the admin's language
 * (or its English name, or its address).
 */
import { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { CornerDownLeft } from 'lucide-react';
import { useTranslation, type TranslationKey } from '@/i18n';
import en from '@/i18n/locales/en';
import {
  CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList,
} from '@/components/ui/command';
import { DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { isSearchKey } from '@/lib/shortcuts';
import { ADMIN_NAV, ADMIN_NAV_GROUPS, adminNavLabelKey } from './adminNav';

/** The English name of a page, so "users" also finds «کاربران». */
function englishLabel(key: TranslationKey): string {
  const value = key.split('.').reduce<unknown>((node, part) => (node && typeof node === 'object' ? (node as Record<string, unknown>)[part] : undefined), en);
  return typeof value === 'string' ? value : '';
}

export function AdminCommandPalette({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { t, dir } = useTranslation();
  const navigate = useNavigate();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && isSearchKey(e)) {
        e.preventDefault();
        onOpenChange(!open);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onOpenChange]);

  const go = (path: string) => {
    onOpenChange(false);
    navigate(path);
  };

  return (
    <CommandDialog open={open} onOpenChange={onOpenChange}>
      <DialogTitle className="sr-only">{t('admin.nav.search')}</DialogTitle>
      <DialogDescription className="sr-only">{t('admin.nav.searchPlaceholder')}</DialogDescription>
      <div dir={dir}>
        <CommandInput placeholder={t('admin.nav.searchPlaceholder')} />
        <CommandList className="max-h-[60vh]">
          <CommandEmpty>{t('admin.nav.noResults')}</CommandEmpty>
          {ADMIN_NAV_GROUPS.map(group => (
            <CommandGroup key={group} heading={t(`admin.nav.groups.${group}` as TranslationKey)}>
              {ADMIN_NAV.filter(item => item.group === group).map(item => {
                const labelKey = adminNavLabelKey(item);
                const label = t(labelKey);
                return (
                  <CommandItem
                    key={item.key}
                    value={`${label} ${englishLabel(labelKey)} ${item.path}`}
                    onSelect={() => go(item.path)}
                    className="group gap-3"
                  >
                    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border bg-background text-muted-foreground">
                      <item.icon className="h-4 w-4" />
                    </span>
                    <span className="truncate">{label}</span>
                    <CornerDownLeft className="ms-auto h-3.5 w-3.5 text-muted-foreground opacity-0 group-data-[selected=true]:opacity-100" />
                  </CommandItem>
                );
              })}
            </CommandGroup>
          ))}
        </CommandList>
      </div>
    </CommandDialog>
  );
}
