/**
 * The conversation's translation, above its messages: a quiet button while it
 * is off (it says what translation uses before it is turned on), and a line
 * with both languages while it is on (docs/visitor-widget/P2B.md §9.1).
 */
import { useState, type ReactNode } from 'react';
import { ArrowLeftRight, ChevronDown, Languages, Loader2 } from 'lucide-react';
import { useTranslation } from '@/i18n';
import type { ThreadTranslation } from '@/hooks/useThreadTranslation';
import { AiAgentApiError } from '@/lib/ai-agent/client';
import { isolateBidi } from '@/lib/bidi';
import { cn } from '@/lib/utils';
import { toast } from '@/hooks/use-toast';
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { VISITOR_LANGUAGES, visitorLanguage } from '../../../../shared/visitorLanguages';
import { useBothTexts } from './bothTexts';
import { languageLabel, translationErrorWords } from './words';

type Props = {
  translation: Pick<ThreadTranslation,
    'available' | 'settings' | 'settingsState' | 'gate' | 'reloadSettings' | 'setEnabled' | 'setVisitorLanguage' | 'setReadingLanguage' | 'stopped' | 'resume'>;
};

const codeOf = (error: unknown) => (error instanceof AiAgentApiError ? error.code : null);

/** In the thread's header, while translation is off. Turning it on is confirmed with what it uses. */
export function TranslateThreadButton({ translation, className, iconOnly }: Props & { className?: string; iconOnly?: boolean }) {
  const { t, dir } = useTranslation();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  if (!translation.available || translation.settings?.enabled) return null;

  const turnOn = async () => {
    setSaving(true);
    setFailed(null);
    try {
      await translation.setEnabled(true, true);
      setOpen(false);
    } catch (error) {
      setFailed(translationErrorWords(t, codeOf(error)));
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <button
        type="button"
        data-translation="bar"
        data-translation-state="off"
        aria-label={t('messageTranslation.bar.translateTip')}
        title={t('messageTranslation.bar.translateTip')}
        onClick={() => { setFailed(null); setOpen(true); }}
        className={cn(
          'inline-flex items-center gap-1.5 rounded-md p-2 text-[12px] font-medium text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
          className,
        )}
      >
        <Languages className="h-4 w-4 shrink-0" aria-hidden />
        {!iconOnly && <span>{t('messageTranslation.bar.translate')}</span>}
      </button>
      <AlertDialog open={open} onOpenChange={(next) => { if (!saving) setOpen(next); }}>
        <AlertDialogContent dir={dir} data-translation="opt-in">
          <AlertDialogHeader>
            <AlertDialogTitle>{t('messageTranslation.optIn.title')}</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-3 text-start">
                <p>{t('messageTranslation.optIn.intro')}</p>
                <ul className="list-disc space-y-1.5 ps-5">
                  <li className="font-medium text-foreground">{t('messageTranslation.optIn.credit')}</li>
                  <li>{t('messageTranslation.optIn.newest')}</li>
                  <li>{t('messageTranslation.optIn.corrections')}</li>
                  <li>{t('messageTranslation.optIn.everyone')}</li>
                </ul>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          {failed && <p role="alert" className="text-sm text-destructive">{failed}</p>}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={saving}>{t('messageTranslation.optIn.cancel')}</AlertDialogCancel>
            <Button onClick={() => { void turnOn(); }} disabled={saving}>
              {saving && <Loader2 className="me-1.5 h-4 w-4 animate-spin" aria-hidden />}
              {t(saving ? 'messageTranslation.optIn.turningOn' : 'messageTranslation.optIn.turnOn')}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

const AUTOMATIC = '';

/** Both languages, each with its menu; or that it could not be read. Nothing while translation is off. */
export function ThreadTranslationBar({ translation, className }: Props & { className?: string }) {
  const { t, dir, locale } = useTranslation();
  const [saving, setSaving] = useState(false);
  const { both, showBoth } = useBothTexts();
  const { settings, gate, stopped } = translation;

  const line = cn('shrink-0 border-b border-border/50 bg-primary/5 px-3 py-1.5 text-[12px] text-foreground', className);

  if (gate === 'unknown') {
    return (
      <div data-translation="bar" data-translation-state="error" role="alert" dir={dir} className={cn(line, 'flex flex-wrap items-center gap-x-2 gap-y-1')}>
        <span>{t('messageTranslation.bar.loadFailed')}</span>
        <button type="button" className="font-semibold text-primary hover:underline" onClick={translation.reloadSettings}>
          {t('messageTranslation.bar.reload')}
        </button>
      </div>
    );
  }
  if (gate !== 'on' || !settings) return null;

  const change = async (save: () => Promise<void>) => {
    setSaving(true);
    try {
      await save();
    } catch (error) {
      toast({ title: t('messageTranslation.bar.changeFailed'), description: translationErrorWords(t, codeOf(error)), variant: 'destructive' });
    } finally {
      setSaving(false);
    }
  };
  const { visitor_language: visitor, visitor_language_source: source, reading_language: reading } = settings;
  const automatic = source === 'operator' || !visitor
    ? t('messageTranslation.bar.automatic')
    : t('messageTranslation.bar.automaticWith', { language: isolateBidi(languageLabel(visitor, locale)) });

  return (
    <div data-translation="bar" data-translation-state="on" role="group" aria-label={t('messageTranslation.bar.label')} dir={dir} className={line}>
      <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
        <Languages className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden />
        <LanguageMenu
          label={t('messageTranslation.bar.visitorWrites')}
          title={t('messageTranslation.bar.visitorMenu')}
          shown={visitor}
          value={source === 'operator' && visitor ? visitor : AUTOMATIC}
          first={automatic}
          disabled={saving}
          onChange={(id) => { void change(() => translation.setVisitorLanguage(id)); }}
        />
        <ArrowLeftRight className="h-3 w-3 shrink-0 text-muted-foreground" aria-hidden />
        <LanguageMenu
          label={t('messageTranslation.bar.youRead')}
          title={t('messageTranslation.bar.readingMenu')}
          hint={t('messageTranslation.bar.readingHint')}
          shown={reading}
          value={settings.reading_language_chosen ? reading : AUTOMATIC}
          first={t('messageTranslation.bar.panelLanguage')}
          disabled={saving}
          onChange={(id) => { void change(() => translation.setReadingLanguage(id)); }}
        >
          <DropdownMenuCheckboxItem checked={both} onCheckedChange={showBoth}>{t('messageTranslation.bar.bothTexts')}</DropdownMenuCheckboxItem>
        </LanguageMenu>
        {saving && <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" aria-hidden />}
        <button
          type="button"
          disabled={saving}
          onClick={() => { void change(() => translation.setEnabled(false)); }}
          className="ms-auto rounded px-1.5 py-1 font-medium text-muted-foreground hover:text-foreground hover:underline disabled:opacity-60"
        >
          {t('messageTranslation.bar.turnOff')}
        </button>
      </div>
      {!visitor && <p role="status" className="mt-1 text-warning">{t('messageTranslation.bar.unknown')}</p>}
      {stopped && (
        <p role="alert" data-translation-stopped={stopped} className="mt-1 text-muted-foreground">
          {t('messageTranslation.bar.stopped')} {translationErrorWords(t, stopped)}{' '}
          <button type="button" className="font-semibold text-primary hover:underline" onClick={translation.resume}>
            {t('messageTranslation.bar.resume')}
          </button>
        </p>
      )}
    </div>
  );
}

function LanguageMenu({ label, title, hint, shown, value, first, disabled, onChange, children }: {
  label: string;
  title: string;
  hint?: string;
  /** What else is chosen here, above the languages. */
  children?: ReactNode;
  /** The language in use now; null while it is not known. */
  shown: string | null;
  /** The one chosen; AUTOMATIC for the first row. */
  value: string;
  first: string;
  disabled: boolean;
  onChange: (id: string | null) => void;
}) {
  const { t, locale } = useTranslation();
  const name = shown ? languageLabel(shown, locale) : t('messageTranslation.bar.choose');
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          disabled={disabled}
          aria-label={`${title}: ${name}`}
          className="inline-flex max-w-full items-center gap-1 rounded px-1.5 py-1 hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
        >
          <span className="text-muted-foreground">{label}:</span>
          <bdi className={cn('truncate font-semibold', !shown && 'text-warning')}>{name}</bdi>
          <ChevronDown className="h-3 w-3 shrink-0 text-muted-foreground" aria-hidden />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-[min(20rem,60vh)] w-60 overflow-y-auto">
        <DropdownMenuLabel className="text-[12px]">
          {title}
          {hint && <span className="block font-normal text-muted-foreground">{hint}</span>}
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        {children && <>{children}<DropdownMenuSeparator /></>}
        <DropdownMenuRadioGroup value={value} onValueChange={(id) => { if (id !== value) onChange(id || null); }}>
          <DropdownMenuRadioItem value={AUTOMATIC}>{first}</DropdownMenuRadioItem>
          {VISITOR_LANGUAGES.map((language) => (
            <DropdownMenuRadioItem key={language.id} value={language.id} textValue={language.english}>
              <bdi lang={language.id} dir={visitorLanguage(language.id)?.dir}>{language.name}</bdi>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
