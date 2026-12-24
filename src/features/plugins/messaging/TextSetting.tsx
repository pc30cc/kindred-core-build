/**
 * One text a bot sends, as a field: how much of it still fits, and the way
 * back to the text it started with. An empty field shows that starting text,
 * because that is what customers then get.
 */
import type { ReactNode } from 'react';
import { RotateCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { useTranslation } from '@/i18n';
import { LOCALE_CONFIG, type Locale } from '@/i18n/config';
import { cn } from '@/lib/utils';
import { GuideText } from '../GuideText';

export function TextSetting({ id, label, prefix, hint, value, starting, placeholder = starting, limit, lines = 1, locale, disabled = false, onChange }: {
  id: string;
  label: string;
  /** Before the label: the entry's icon, or its command. */
  prefix?: ReactNode;
  hint?: string;
  value: string;
  /** The text it starts with; without one there is nothing to go back to. */
  starting?: string;
  placeholder?: string;
  limit: number;
  lines?: number;
  /** The language the text is written in; without one the text itself decides its direction. */
  locale?: Locale;
  disabled?: boolean;
  onChange: (value: string) => void;
}) {
  const { t } = useTranslation();
  const field = {
    id,
    value,
    disabled,
    placeholder,
    maxLength: limit,
    // A greeting or a description, never something of the person who writes it.
    autoComplete: 'off',
    lang: locale,
    dir: locale ? LOCALE_CONFIG[locale].dir : 'auto',
    'aria-describedby': hint ? `${id}-hint ${id}-count` : `${id}-count`,
  };
  const changed = starting !== undefined && value.trim() !== '' && value !== starting;
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <Label htmlFor={id} className="flex min-w-0 items-center gap-1.5 leading-snug">
          {prefix}
          <span className="min-w-0">{label}</span>
        </Label>
        <div className="ms-auto flex items-center gap-1">
          {changed && !disabled && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-xs text-muted-foreground"
              onClick={() => onChange(starting)}
              aria-label={`${t('plugins.messenger.text.reset')}: ${label}`}
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden />
              {t('plugins.messenger.text.reset')}
            </Button>
          )}
          <span
            id={`${id}-count`}
            className={cn('text-xs tabular-nums', value.length > limit ? 'font-medium text-destructive' : 'text-muted-foreground')}
          >
            {t('plugins.messenger.text.count', { count: value.length, limit })}
          </span>
        </div>
      </div>
      {lines > 1 ? (
        <Textarea {...field} rows={lines} className="min-h-0 resize-y leading-relaxed" onChange={(event) => onChange(event.target.value)} />
      ) : (
        <Input {...field} onChange={(event) => onChange(event.target.value)} />
      )}
      {hint && <p id={`${id}-hint`} className="text-xs leading-relaxed text-muted-foreground"><GuideText>{hint}</GuideText></p>}
    </div>
  );
}

/** The same fields once per language the bot answers in; no tabs where it only has one. */
export function LanguageTabs({ locales, current, onChange, children }: {
  locales: readonly Locale[];
  current: Locale;
  onChange: (locale: Locale) => void;
  children: ReactNode;
}) {
  const { t, dir } = useTranslation();
  if (locales.length < 2) return <>{children}</>;
  return (
    <Tabs value={current} onValueChange={(value) => onChange(value as Locale)} dir={dir}>
      <TabsList aria-label={t('plugins.messenger.text.languages')}>
        {locales.map((locale) => (
          <TabsTrigger key={locale} value={locale} lang={locale}>{LOCALE_CONFIG[locale].nativeLabel}</TabsTrigger>
        ))}
      </TabsList>
      <TabsContent value={current} className="mt-4">{children}</TabsContent>
    </Tabs>
  );
}
