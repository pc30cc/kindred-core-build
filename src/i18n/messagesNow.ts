import en, { type TranslationKeys } from './locales/en';

let now: TranslationKeys = en;

/**
 * The texts of the language the page is shown in, for code outside React (an
 * error toast, src/lib/errorText.ts). A component uses `useTranslation`,
 * which also follows a switch of the language.
 */
export const messagesNow = (): TranslationKeys => now;

/** Only the provider says which they are (src/i18n/index.tsx). */
export function setMessagesNow(messages: TranslationKeys): void {
  now = messages;
}
