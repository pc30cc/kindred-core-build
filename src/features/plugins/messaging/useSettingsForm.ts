/**
 * A messenger's settings while they are edited: who answers, the away
 * message, the menu and every text. The messages and the menu share one
 * draft and one save, so neither can overwrite the other.
 */
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from '@/i18n';
import type { Locale } from '@/i18n/config';
import { pluginsApi, type TelegramHandlingMode, type TelegramSettings } from '@/lib/plugins-api';
import { toast } from '@/lib/toast';
import type { PluginErrorWords } from '../pluginErrors';
import type { CommandKey, TextKey } from './messenger';
import { botStatusKey } from './useBotStatus';
import { same, useDraft } from './useDraft';

export interface SettingsForm {
  /** What the fields show: what is saved, with what was changed since. */
  values: TelegramSettings;
  /** The texts a bot starts with. */
  defaults: TelegramSettings | undefined;
  dirty: boolean;
  saving: boolean;
  problem: PluginErrorWords | null;
  setHandlingMode: (mode: TelegramHandlingMode) => void;
  setMenu: (menu: Partial<TelegramSettings['menu']>) => void;
  setText: (locale: Locale, key: TextKey, text: string) => void;
  setLabel: (locale: Locale, key: CommandKey, label: string) => void;
  save: () => Promise<void>;
  discard: () => void;
}

/** A text that was emptied goes back to the one the bot starts with: customers never get an empty message. */
function filled<T extends object>(texts: T, starting: T): T {
  const entries = Object.entries(texts).map(([key, text]) => [key, String(text).trim() ? text : starting[key as keyof T]]);
  return Object.fromEntries(entries) as T;
}

function withStartingTexts(settings: TelegramSettings, defaults: TelegramSettings | undefined): TelegramSettings {
  if (!defaults) return settings;
  const { locales, commandLocales } = settings;
  return {
    ...settings,
    locales: {
      en: filled(locales.en, defaults.locales.en),
      fa: filled(locales.fa, defaults.locales.fa),
      tr: filled(locales.tr, defaults.locales.tr),
    },
    commandLocales: {
      en: filled(commandLocales.en, defaults.commandLocales.en),
      fa: filled(commandLocales.fa, defaults.commandLocales.fa),
      tr: filled(commandLocales.tr, defaults.commandLocales.tr),
    },
  };
}

const PARTS = ['handlingMode', 'menu', 'locales', 'commandLocales'] as const;

export function useSettingsForm({ workspaceId, provider, name, saved, defaults }: {
  workspaceId: string;
  provider: string;
  name: string;
  saved: TelegramSettings;
  defaults: TelegramSettings | undefined;
}): SettingsForm {
  const { t } = useTranslation();
  const client = useQueryClient();
  const { change, save, ...draft } = useDraft({ workspaceId, provider, name, part: 'settings', saved });

  const send = async (edited: TelegramSettings, now: TelegramSettings): Promise<TelegramSettings> => {
    const next = withStartingTexts(edited, defaults);
    // Whole parts, because an API from before this panel puts them in the place of the saved ones.
    const parts = PARTS.filter((part) => !same(next[part], now[part]));
    if (!parts.length) return now;
    const { settings } = await pluginsApi.updateSettings(workspaceId, provider, Object.fromEntries(parts.map((part) => [part, next[part]])));
    return settings ?? next;
  };

  return {
    ...draft,
    defaults,
    setHandlingMode: (handlingMode) => change({ handlingMode }),
    setMenu: (menu) => change({ menu }),
    setText: (locale, key, text) => change({ locales: { [locale]: { [key]: text } } }),
    setLabel: (locale, key, label) => change({ commandLocales: { [locale]: { [key]: label } } }),
    save: async () => {
      if (!(await save(send))) return;
      toast.success(t('plugins.messenger.save.done'));
      // The server may have taken the AI assistant out again; the status says why.
      void client.invalidateQueries({ queryKey: botStatusKey(provider, workspaceId) });
    },
  };
}
