/**
 * What a messenger shows about the connected account: the bot's name and
 * descriptions at Telegram, the business profile at WhatsApp. Saved at the
 * provider itself; what it does not let us change is said, with where to.
 */
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { IdCard } from 'lucide-react';
import { Panel, SectionHeading } from '@/features/calls/callCenterUi';
import { useTranslation, type TranslationKey } from '@/i18n';
import { PluginApiError, pluginsApi, waitForOperation, type TelegramSettings, type TelegramStatus } from '@/lib/plugins-api';
import { toast } from '@/lib/toast';
import type { BotProviderDescriptor } from '../../../../shared/channels/botProviders';
import { usePluginErrors } from '../pluginErrors';
import { SaveBar } from './SaveBar';
import { TextSetting } from './TextSetting';
import { botStatusKey } from './useBotStatus';
import { useDraft } from './useDraft';

type Profile = TelegramSettings['profile'];

/** Telegram's limits; WhatsApp's are the same or wider. */
const FIELDS = [
  { key: 'name', limit: 64, lines: 1 },
  { key: 'shortDescription', limit: 120, lines: 2 },
  { key: 'description', limit: 512, lines: 4 },
] as const satisfies readonly { key: keyof Profile; limit: number; lines: number }[];

export function ProfileSection({ workspaceId, bot, name, status, saved, disabled, onChanged }: {
  workspaceId: string;
  bot: BotProviderDescriptor;
  name: string;
  status: TelegramStatus;
  saved: Profile;
  disabled: boolean;
  onChanged: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const { words } = usePluginErrors(name);
  const { values, dirty, change, discard } = useDraft<Profile>(workspaceId, bot.id, 'profile', saved);
  // WhatsApp's name is given by Meta after a check of its own.
  const fields = FIELDS.filter(({ key }) => key !== 'name' || bot.dialect === 'telegram-bot');

  const save = useMutation({
    mutationFn: async () => {
      const changed = (key: keyof Profile) => (values[key] !== saved[key] && values[key].trim() ? values[key].trim() : undefined);
      const patch = { name: changed('name'), short_description: changed('shortDescription'), description: changed('description') };
      if (Object.values(patch).some(Boolean)) {
        const result = await pluginsApi.telegramProfile(workspaceId, patch, bot.id);
        if ('pending' in result) {
          const operation = await waitForOperation(workspaceId, result.operationId);
          if (operation.status !== 'succeeded') throw new PluginApiError(operation.errorCode ?? 'worker_pending', 0);
        }
      }
      // Ours last: what is kept here is what the provider has accepted.
      await pluginsApi.updateSettings(workspaceId, bot.id, { profile: values });
      return values;
    },
    onSuccess: (profile) => {
      client.setQueryData<TelegramStatus>(
        botStatusKey(bot.id, workspaceId),
        (current) => current?.settings && { ...current, settings: { ...current.settings, profile } },
      );
      discard();
      toast.success(t('plugins.messenger.save.done'), { description: t('plugins.messenger.profile.delay', { provider: name }) });
      void onChanged();
    },
  });

  return (
    <>
      <Panel className="space-y-5 sm:p-5">
        <SectionHeading icon={IdCard} title={t('plugins.messenger.profile.title', { provider: name })} />
        <p className="text-sm leading-relaxed text-muted-foreground">{t('plugins.messenger.profile.hint', { provider: name })}</p>
        {fields.map(({ key, limit, lines }) => (
          <TextSetting
            key={key}
            id={`bot-profile-${key}`}
            label={t(`plugins.${bot.id}.profile.${key}.label` as TranslationKey)}
            hint={t(`plugins.${bot.id}.profile.${key}.hint` as TranslationKey)}
            placeholder={key === 'name' ? status.integration?.botName ?? undefined : undefined}
            value={values[key]}
            limit={limit}
            lines={lines}
            disabled={disabled || save.isPending}
            onChange={(text) => change({ [key]: text })}
          />
        ))}
        <p className="border-t border-border/60 pt-4 text-xs leading-relaxed text-muted-foreground">
          {t(`plugins.${bot.id}.profile.elsewhere` as TranslationKey)}
        </p>
      </Panel>
      {!disabled && (
        <SaveBar
          dirty={dirty}
          saving={save.isPending}
          problem={save.error ? words(save.error) : null}
          saveLabel={t('plugins.messenger.profile.save', { provider: name })}
          onSave={() => save.mutate()}
          onDiscard={() => {
            save.reset();
            discard();
          }}
        />
      )}
    </>
  );
}
