/**
 * What a messenger shows about the connected account: the bot's name and
 * descriptions at Telegram, the business profile at WhatsApp. Saved at the
 * provider itself; what it does not let us change is said, with where to.
 */
import { IdCard } from 'lucide-react';
import { Panel, SectionHeading } from '@/features/calls/callCenterUi';
import { useTranslation, type TranslationKey } from '@/i18n';
import { PluginApiError, pluginsApi, waitForOperation, type TelegramSettings, type TelegramStatus } from '@/lib/plugins-api';
import { toast } from '@/lib/toast';
import type { BotProviderDescriptor } from '../../../../shared/channels/botProviders';
import { GuideText } from '../GuideText';
import { SaveBar } from './SaveBar';
import { TextSetting } from './TextSetting';
import { useDraft } from './useDraft';

type Profile = TelegramSettings['profile'];

/** Telegram's limits; WhatsApp's are the same or wider. `sentAs`: its name in the request. */
const FIELDS = [
  { key: 'name', sentAs: 'name', limit: 64, lines: 1 },
  { key: 'shortDescription', sentAs: 'short_description', limit: 120, lines: 2 },
  { key: 'description', sentAs: 'description', limit: 512, lines: 4 },
] as const satisfies readonly { key: keyof Profile; sentAs: string; limit: number; lines: number }[];

export function ProfileSection({ workspaceId, bot, name, status, saved, disabled, onChanged }: {
  workspaceId: string;
  bot: BotProviderDescriptor;
  name: string;
  status: TelegramStatus;
  saved: TelegramSettings;
  disabled: boolean;
  onChanged: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const draft = useDraft({ workspaceId, provider: bot.id, name, part: 'profile', saved });
  // WhatsApp's name is given by Meta after a check of its own.
  const isBot = bot.dialect === 'telegram-bot';
  const fields = FIELDS.filter(({ key }) => key !== 'name' || isBot);
  const labelOf = (key: keyof Profile) => t(`plugins.${bot.id}.profile.${key}.label` as TranslationKey);
  /** Telegram takes an emptied description away. Its name stays, and so does every text at WhatsApp. */
  const canBeEmpty = (key: keyof Profile) => isBot && key !== 'name';

  const save = async () => {
    let sent = false;
    const putBack: string[] = [];
    const done = await draft.save(async (edited, now) => {
      const profile = { ...now.profile };
      for (const { key } of fields) {
        if (edited.profile[key] === now.profile[key]) continue;
        const text = edited.profile[key].trim();
        if (text || canBeEmpty(key)) profile[key] = text;
        else if (now.profile[key]) putBack.push(labelOf(key));
      }
      const changes = fields.filter(({ key }) => profile[key] !== now.profile[key]);
      if (!changes.length) return now;
      const patch = Object.fromEntries(changes.map(({ key, sentAs }) => [sentAs, profile[key]]));
      const result = await pluginsApi.telegramProfile(workspaceId, patch, bot.id);
      if ('pending' in result) {
        const operation = await waitForOperation(workspaceId, result.operationId);
        if (operation.status !== 'succeeded') throw new PluginApiError(operation.errorCode ?? 'worker_pending', 0);
      }
      sent = true;
      // Ours last: what is kept here is what the provider has accepted.
      const { settings } = await pluginsApi.updateSettings(workspaceId, bot.id, { profile });
      return settings ?? { ...now, profile };
    });
    if (!done) return;
    for (const field of putBack) toast.info(t('plugins.messenger.profile.putBack', { field }));
    if (sent) toast.success(t('plugins.messenger.save.done'), { description: t('plugins.messenger.profile.delay', { provider: name }) });
    else if (!putBack.length) toast.success(t('plugins.messenger.save.done'));
    void onChanged();
  };

  return (
    <>
      <Panel className="space-y-5 sm:p-5">
        <SectionHeading wrap icon={IdCard} title={t('plugins.messenger.profile.title', { provider: name })} />
        <p className="text-sm leading-relaxed text-muted-foreground">{t(isBot ? 'plugins.messenger.profile.hintBot' : 'plugins.messenger.profile.hint', { provider: name })}</p>
        {fields.map(({ key, limit, lines }) => (
          <TextSetting
            key={key}
            id={`bot-profile-${key}`}
            label={labelOf(key)}
            hint={t(`plugins.${bot.id}.profile.${key}.hint` as TranslationKey)}
            placeholder={key === 'name' ? status.integration?.botName ?? undefined : undefined}
            value={draft.values.profile[key]}
            limit={limit}
            lines={lines}
            disabled={disabled}
            onChange={(text) => draft.change({ profile: { [key]: text } })}
          />
        ))}
        <p className="border-t border-border/60 pt-4 text-xs leading-relaxed text-muted-foreground">
          <GuideText>{t(`plugins.${bot.id}.profile.elsewhere` as TranslationKey)}</GuideText>
        </p>
      </Panel>
      {!disabled && (
        <SaveBar
          dirty={draft.dirty}
          saving={draft.saving}
          problem={draft.problem}
          saveLabel={t('plugins.messenger.profile.save', { provider: name })}
          onSave={() => void save()}
          onDiscard={draft.discard}
        />
      )}
    </>
  );
}
