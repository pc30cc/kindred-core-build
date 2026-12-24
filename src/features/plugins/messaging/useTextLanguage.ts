import { useState } from 'react';
import { usePlatformRegion } from '@/hooks/usePlatformRegion';
import { useTranslation } from '@/i18n';
import type { Locale } from '@/i18n/config';
import type { BotProviderDescriptor } from '../../../../shared/channels/botProviders';
import { textLocales } from './messenger';

/** The languages the bot's texts are written in, and the one on screen: the panel's own first. */
export function useTextLanguage(bot: BotProviderDescriptor) {
  const { locale } = useTranslation();
  const { allowedLocales } = usePlatformRegion();
  const [picked, setPicked] = useState<Locale>(locale);
  const locales = textLocales(bot, allowedLocales);
  return { locales, current: locales.includes(picked) ? picked : locales[0], setCurrent: setPicked };
}
