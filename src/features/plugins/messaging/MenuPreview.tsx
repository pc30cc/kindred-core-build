/**
 * The menu as customers see it in this messenger, following every key press:
 * the welcome and the menu's words in one message, and the buttons where that
 * messenger puts them (server/services/channels/telegram/menu.ts; WhatsApp
 * and Instagram: channels/providers/<provider>/client.ts).
 */
import { useTranslation } from '@/i18n';
import { LOCALE_CONFIG, type Locale } from '@/i18n/config';
import { cn } from '@/lib/utils';
import type { BotProviderDescriptor } from '../../../../shared/channels/botProviders';
import { buttonText, textLimit, type CommandKey, type TextKey } from './messenger';
import type { SettingsForm } from './useSettingsForm';

const KEY = 'min-w-0 break-words rounded-lg border border-border/70 bg-card px-3 py-2 text-center text-xs font-medium text-foreground';

export function MenuPreview({ bot, name, form, locale }: {
  bot: BotProviderDescriptor;
  name: string;
  form: SettingsForm;
  locale: Locale;
}) {
  const { t } = useTranslation();
  const { values, defaults } = form;
  // Emptied: the customer gets the text the bot starts with.
  const text = (key: TextKey) => values.locales[locale][key].trim() || defaults?.locales[locale][key];
  const button = (key: CommandKey) => buttonText(bot, key, values.commandLocales[locale][key].trim() || defaults?.commandLocales[locale][key] || '');
  const reading = [values.menu.guidesEnabled && ('guides' as const), values.menu.faqEnabled && ('faq' as const)].filter(Boolean) as CommandKey[];
  const entries: CommandKey[] = [...reading, 'new'];
  const hint = text('menuHint');

  return (
    <figure className="space-y-2" data-menu-preview>
      <figcaption className="text-xs font-medium text-muted-foreground">{t('plugins.messenger.menu.preview', { provider: name })}</figcaption>
      <div dir={LOCALE_CONFIG[locale].dir} lang={locale} data-latin-digits className="space-y-2 rounded-xl border border-border/70 bg-muted/40 p-3">
        <div className="w-fit max-w-[92%] space-y-2 whitespace-pre-line break-words rounded-2xl rounded-ss-sm bg-card px-3.5 py-2.5 text-sm leading-relaxed text-foreground shadow-sm">
          <p>{text('welcome')}</p>
          <p className={cn(bot.keyboardStyle !== 'instagram-quick-reply' && 'font-semibold')}>{text('menuTitle')}</p>
          <p>{hint}</p>
        </div>
        {bot.keyboardStyle === 'telegram' ? (
          <div className="space-y-1.5 pt-1">
            <p className="truncate rounded-lg border border-border/70 bg-card px-3 py-2 text-xs text-muted-foreground">
              {hint?.slice(0, textLimit(bot, 'offlineInputHint'))}
            </p>
            {reading.length > 0 && (
              <div className="grid auto-cols-fr grid-flow-col gap-1.5">
                {reading.map((key) => <span key={key} className={KEY}>{button(key)}</span>)}
              </div>
            )}
            <span className={cn(KEY, 'block')}>{button('new')}</span>
          </div>
        ) : (
          <div className={bot.keyboardStyle === 'whatsapp-interactive' ? 'grid max-w-[92%] gap-1.5' : 'flex flex-wrap gap-1.5'}>
            {entries.map((key) => (
              <span key={key} className={cn(KEY, 'text-primary', bot.keyboardStyle === 'instagram-quick-reply' && 'rounded-full')}>{button(key)}</span>
            ))}
          </div>
        )}
      </div>
    </figure>
  );
}
