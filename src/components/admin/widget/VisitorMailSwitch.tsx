/**
 * Super Admin → Widget settings → Visitor languages: "Mail visitors in their
 * widget's language" (PUT /api/admin/visitor-languages/mail, migration 449e,
 * docs/visitor-widget/P2E.md §8.3). Apart from the list and saved by itself:
 * the list's unsaved edits stay as they are. Off, the reply e-mail keeps the
 * platform's languages; on, it follows a Published language its template has.
 */
import { AlertTriangle, Loader2, Mail } from 'lucide-react';
import { useTranslation } from '@/i18n';
import { toast } from '@/hooks/use-toast';
import { AdminPanel } from '@/components/admin/AdminUi';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { useSaveAdminVisitorMail, visitorLanguageErrorText, visitorLanguageNames, VisitorLanguagesError, type AdminVisitorLanguages } from '@/hooks/useVisitorLanguages';

const ID = 'visitor-mail-languages';

export function VisitorMailSwitch({ data }: { data: AdminVisitorLanguages }) {
  const { t } = useTranslation();
  const save = useSaveAdminVisitorMail();
  // An older backend has no such switch.
  if (!data.mail) return null;
  const { ready, enabled } = data.mail;
  const beyond = data.enabled.filter((id) => !data.regionLanguages.includes(id));

  const change = (next: boolean) => save.mutate(next, {
    onSuccess: () => toast({ title: t(next ? 'visitorLanguages.admin.mail.turnedOn' : 'visitorLanguages.admin.mail.turnedOff') }),
    onError: (err) => toast({
      title: t('visitorLanguages.admin.mail.failed'),
      description: (err instanceof VisitorLanguagesError ? visitorLanguageErrorText(t, err.code) : null) ?? t('visitorLanguages.errors.generic'),
      variant: 'destructive',
    }),
  });

  return (
    <div data-visitor-mail>
      <AdminPanel icon={Mail} title={t('visitorLanguages.admin.mail.title')} description={t('visitorLanguages.admin.mail.description')}>
        <div className="space-y-3">
          {!ready && (
            <p className="flex items-start gap-2 rounded-lg bg-warning/10 px-3 py-2 text-xs leading-relaxed text-amber-800 dark:text-amber-300">
              <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0" aria-hidden />
              <span>{t('visitorLanguages.admin.mail.migrationNote')}</span>
            </p>
          )}
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0 space-y-1">
              <Label htmlFor={ID} className="text-sm font-medium">{t('visitorLanguages.admin.mail.label')}</Label>
              <p id={`${ID}-hint`} className="text-xs leading-relaxed text-muted-foreground">
                {beyond.length
                  ? t('visitorLanguages.admin.mail.hint', { languages: visitorLanguageNames(beyond) })
                  : t('visitorLanguages.admin.mail.nothingYet')}
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {save.isPending && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" aria-hidden />}
              <Switch id={ID} aria-describedby={`${ID}-hint`} checked={enabled} disabled={!ready || save.isPending} onCheckedChange={change} />
            </div>
          </div>
          <p className="text-[11px] leading-relaxed text-muted-foreground">{t('visitorLanguages.admin.mail.templates')}</p>
        </div>
      </AdminPanel>
    </div>
  );
}
