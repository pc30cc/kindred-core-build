/**
 * A messenger's settings while they are edited: who answers, the away
 * message, the menu and every text. The messages and the menu share one
 * draft and one save, so neither can overwrite the other.
 */
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from '@/i18n';
import type { Locale } from '@/i18n/config';
import { pluginsApi, type TelegramHandlingMode, type TelegramSettings, type TelegramStatus } from '@/lib/plugins-api';
import { toast } from '@/lib/toast';
import { usePluginErrors, type PluginErrorWords } from '../pluginErrors';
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
  save: () => void;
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

export function useSettingsForm({ workspaceId, provider, name, saved, defaults }: {
  workspaceId: string;
  provider: string;
  name: string;
  saved: TelegramSettings;
  defaults: TelegramSettings | undefined;
}): SettingsForm {
  const { t } = useTranslation();
  const client = useQueryClient();
  const { words } = usePluginErrors(name);
  const { values, dirty, change, discard } = useDraft(workspaceId, provider, 'settings', saved);

  const save = useMutation({
    mutationFn: async () => {
      const next = withStartingTexts(values, defaults);
      // Whole parts, and only those that changed: the server keeps the rest.
      const parts = (['handlingMode', 'menu', 'locales', 'commandLocales'] as const).filter((part) => !same(next[part], saved[part]));
      if (!parts.length) return saved;
      const { settings } = await pluginsApi.updateSettings(
        workspaceId,
        provider,
        Object.fromEntries(parts.map((part) => [part, next[part]])),
      );
      return settings ?? next;
    },
    onSuccess: (settings) => {
      const statusKey = botStatusKey(provider, workspaceId);
      client.setQueryData<TelegramStatus>(statusKey, (status) => status && { ...status, settings });
      discard();
      toast.success(t('plugins.messenger.save.done'));
      // The server may have taken the AI assistant out again; the status says why.
      void client.invalidateQueries({ queryKey: statusKey });
    },
  });

  return {
    values,
    defaults,
    dirty,
    saving: save.isPending,
    problem: save.error ? words(save.error) : null,
    setHandlingMode: (handlingMode) => change({ handlingMode }),
    setMenu: (menu) => change({ menu }),
    setText: (locale, key, text) => change({ locales: { [locale]: { [key]: text } } }),
    setLabel: (locale, key, label) => change({ commandLocales: { [locale]: { [key]: label } } }),
    save: () => save.mutate(),
    discard: () => {
      save.reset();
      discard();
    },
  };
}
