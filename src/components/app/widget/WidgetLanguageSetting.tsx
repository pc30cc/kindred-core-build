/**
 * Widget → Appearance → Language, once the Super Admin has set visitor
 * languages up (shared/visitorLanguages.ts): Automatic, with the languages a
 * visitor may choose from, or one language for everybody.
 *
 * `widget_language` is 'auto' or an id, `widget_languages` null (all of the
 * platform's) or some of them. The workspace's own `locale`, which the AI,
 * the e-mails and the help center read, moves only to a language they have.
 */
import { useId } from 'react';
import { useTranslation } from '@/i18n';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { visitorLanguageName, type WorkspaceVisitorLanguages } from '@/hooks/useVisitorLanguages';
import type { WidgetSettings } from '@/types/models';
import { offeredVisitorLanguages } from '../../../../shared/visitorLanguages';

export function WidgetLanguageSetting({ settings, languages, regionLocales, current, disabled, onChange }: {
  settings: Partial<WidgetSettings>;
  languages: WorkspaceVisitorLanguages;
  /** The languages the AI, the e-mails and the help center have. */
  regionLocales: readonly string[];
  /** The language a visitor reads now whose browser asks for none of them. */
  current: string;
  disabled?: boolean;
  onChange: (patch: Partial<WidgetSettings>) => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const all = languages.offered.map((language) => language.id);
  const fixed = settings.widget_language && settings.widget_language !== 'auto' ? settings.widget_language : null;
  const withdrawn = fixed && !all.includes(fixed) ? fixed : null;
  const on = offeredVisitorLanguages({ enabled: all, fallback: null }, settings.widget_languages);

  const choose = (value: string) => onChange(value === 'auto' || !regionLocales.includes(value)
    ? { widget_language: value }
    : { widget_language: value, locale: value });
  const toggle = (language: string, checked: boolean) => {
    const next = all.filter((x) => (x === language ? checked : on.includes(x)));
    onChange({ widget_languages: next.length === all.length ? null : next });
  };

  return (
    <div className="space-y-2" data-widget-language>
      <Label htmlFor={`${id}-select`} className="text-xs font-medium">{t('widgetPage.appearance.language')}</Label>
      <Select value={withdrawn ? '' : fixed ?? 'auto'} disabled={disabled} onValueChange={choose}>
        <SelectTrigger id={`${id}-select`}><SelectValue placeholder={t('visitorLanguages.workspace.choose')} /></SelectTrigger>
        <SelectContent>
          <SelectItem value="auto">{t('widgetPage.appearance.languageAuto')}</SelectItem>
          {languages.offered.map((language) => <SelectItem key={language.id} value={language.id}>{language.name}</SelectItem>)}
        </SelectContent>
      </Select>
      <p className="text-[11px] leading-relaxed text-muted-foreground">
        {withdrawn
          ? t('visitorLanguages.workspace.withdrawn', { language: visitorLanguageName(withdrawn), current: visitorLanguageName(current) })
          : fixed
            ? t('visitorLanguages.workspace.fixedHint', { language: visitorLanguageName(fixed) })
            : on.length > 1
              ? t('visitorLanguages.workspace.autoHint')
              : t('visitorLanguages.workspace.autoOneHint', { language: visitorLanguageName(current) })}
      </p>
      {!fixed && all.length > 1 && (
        <fieldset className="space-y-2 rounded-lg border p-3" disabled={disabled}>
          <legend className="px-1 text-xs font-medium">{t('visitorLanguages.workspace.offered')}</legend>
          <div className="grid gap-x-4 gap-y-2.5 sm:grid-cols-2">
            {languages.offered.map((language) => {
              const checked = on.includes(language.id);
              return (
                <div key={language.id} className="flex items-center gap-2">
                  <Checkbox
                    id={`${id}-${language.id}`}
                    checked={checked}
                    disabled={disabled || (checked && on.length === 1)}
                    onCheckedChange={(value) => toggle(language.id, value === true)}
                  />
                  <Label htmlFor={`${id}-${language.id}`} className="text-xs font-normal"><bdi lang={language.id}>{language.name}</bdi></Label>
                </div>
              );
            })}
          </div>
          {on.length === 1 && (
            <p className="text-[11px] leading-relaxed text-muted-foreground">
              {t('visitorLanguages.workspace.oneLeft')} {t('visitorLanguages.workspace.lastOne')}
            </p>
          )}
        </fieldset>
      )}
      <p className="text-[11px] leading-relaxed text-muted-foreground">{t('visitorLanguages.workspace.keepsNote')}</p>
    </div>
  );
}
