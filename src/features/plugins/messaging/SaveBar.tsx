/**
 * The one Save of a section: whether anything is unsaved, saving or
 * discarding it, and why a save did not work (what was typed stays).
 */
import { AlertCircle, CheckCircle2, CircleDot, ExternalLink, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useTranslation } from '@/i18n';
import { cn } from '@/lib/utils';
import type { PluginErrorWords } from '../pluginErrors';

export function SaveBar({ dirty, saving, problem, saveLabel, onSave, onDiscard }: {
  dirty: boolean;
  saving: boolean;
  problem: PluginErrorWords | null;
  saveLabel?: string;
  onSave: () => void;
  onDiscard: () => void;
}) {
  const { t } = useTranslation();
  const refused = dirty && !saving && problem;
  const { icon: Icon, text, tone } = refused
    ? { icon: AlertCircle, text: `${refused.title}. ${refused.body}`, tone: 'text-destructive' }
    : dirty
      ? { icon: CircleDot, text: t(saving ? 'plugins.messenger.save.saving' : 'plugins.messenger.save.unsaved'), tone: 'text-warning' }
      : { icon: CheckCircle2, text: t('plugins.messenger.save.clean'), tone: 'text-muted-foreground' };
  return (
    <div
      // The getting-started checklist keeps above it (SetupChecklist).
      data-bottom-bar
      data-dirty={dirty}
      className={cn(
        'sticky bottom-3 z-20 rounded-xl border border-border/70 bg-background/95 px-4 py-3 shadow-lg backdrop-blur supports-[backdrop-filter]:bg-background/80',
        // On a phone it would cover the fields while there is nothing to save.
        !dirty && 'max-md:hidden',
      )}
    >
      <div className="flex flex-wrap items-center gap-3">
        <p role={refused ? 'alert' : 'status'} className="flex min-w-0 flex-1 basis-56 items-start gap-2 text-sm text-foreground">
          <Icon className={cn('mt-0.5 h-4 w-4 shrink-0', tone)} aria-hidden />
          <span className="min-w-0">
            {text}
            {refused && refused.code && (
              <span data-latin-digits className="mt-0.5 block text-xs text-muted-foreground">{t('plugins.page.errorCode', { code: refused.code })}</span>
            )}
          </span>
        </p>
        <div className="flex flex-wrap items-center gap-2">
          {refused && refused.signIn && (
            <Button asChild variant="outline">
              {/* In a tab of its own: what is not saved yet stays in this one. */}
              <a href={refused.signIn} target="_blank" rel="noopener noreferrer">
                {t('auth.login')}
                <ExternalLink className="h-4 w-4" aria-hidden />
              </a>
            </Button>
          )}
          <Button type="button" variant="ghost" onClick={onDiscard} disabled={!dirty || saving}>
            {t('plugins.messenger.save.discard')}
          </Button>
          <Button type="button" onClick={onSave} disabled={!dirty || saving}>
            {saving && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}
            {saveLabel ?? t('plugins.messenger.save.save')}
          </Button>
        </div>
      </div>
    </div>
  );
}
