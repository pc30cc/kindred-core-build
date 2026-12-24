/** Some of the texts a messenger sends, one field each, in one language. */
import { useTranslation } from '@/i18n';
import type { Locale } from '@/i18n/config';
import type { BotProviderDescriptor } from '../../../../shared/channels/botProviders';
import { textLimit, textLines, type TextKey } from './messenger';
import { TextSetting } from './TextSetting';
import type { SettingsForm } from './useSettingsForm';

export function BotTexts({ bot, form, locale, disabled, texts }: {
  bot: BotProviderDescriptor;
  form: SettingsForm;
  locale: Locale;
  disabled: boolean;
  /** Which texts, in order, each with a hint where its name is not enough. */
  texts: readonly { key: TextKey; hint?: string }[];
}) {
  const { t } = useTranslation();
  return (
    <>
      {texts.map(({ key, hint }) => (
        <TextSetting
          key={key}
          id={`bot-text-${key}`}
          label={t(`plugins.messenger.text.${key}`)}
          hint={hint}
          value={form.values.locales[locale][key]}
          starting={form.defaults?.locales[locale][key]}
          limit={textLimit(bot, key)}
          lines={textLines(key)}
          locale={locale}
          disabled={disabled}
          onChange={(text) => form.setText(locale, key, text)}
        />
      ))}
    </>
  );
}
