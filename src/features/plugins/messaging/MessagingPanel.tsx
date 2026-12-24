/**
 * The messengers in the panel: Telegram, Bale, WhatsApp, Instagram and X.
 *
 * One panel for the five. What differs between them is a flag of the
 * provider (shared/channels/botProviders.ts), a form of its own
 * (CredentialForm, XSignIn) or a text (src/i18n/plugins/<locale>/channels.ts).
 */
import { useEffect } from 'react';
import { Skeleton } from '@/components/ui/skeleton';
import { useTranslation } from '@/i18n';
import type { TelegramSettings, TelegramStatus } from '@/lib/plugins-api';
import { ErrorState } from '@/pages/app/billing/shared';
import { botProvider, type BotProviderDescriptor } from '../../../../shared/channels/botProviders';
import { isPluginConnected } from '../../../../shared/plugins/state';
import type { PluginPanelProps } from '../panel';
import { usePluginNames } from '../pluginNames';
import { ConnectionSection } from './ConnectionSection';
import { LeaveGuard } from './LeaveGuard';
import { MenuSection } from './MenuSection';
import { MessagesSection } from './MessagesSection';
import { ProfileSection } from './ProfileSection';
import { SaveBar } from './SaveBar';
import { useBotStatus } from './useBotStatus';
import { useUnsavedDrafts } from './useDraft';
import { useSettingsForm } from './useSettingsForm';

export function MessagingPanel(props: PluginPanelProps) {
  const { workspaceId, plugin, section, canSetUp, onChanged } = props;
  const { t } = useTranslation();
  const name = usePluginNames().nameOf(plugin.id);
  const { data: status, isPending, refetch } = useBotStatus(workspaceId, plugin.id);
  const { unsaved, discardAll } = useUnsavedDrafts(workspaceId, plugin.id);

  // Disconnected or removed: what was being changed no longer exists.
  const connected = isPluginConnected(plugin.state);
  useEffect(() => {
    if (!connected) discardAll();
  }, [connected, discardAll]);

  if (isPending) {
    return (
      <div className="space-y-4" aria-busy>
        <Skeleton className="h-40 rounded-xl" />
        <Skeleton className="h-56 rounded-xl" />
      </div>
    );
  }
  const settings = status?.settings;
  if (!status || (section !== 'setup' && !settings)) {
    return <ErrorState message={t('plugins.messenger.loadFailed')} retryLabel={t('plugins.list.retry')} onRetry={() => void refetch()} />;
  }

  const bot = botProvider(plugin.id);
  return (
    <div className="space-y-4">
      {section === 'setup' ? (
        <ConnectionSection {...props} name={name} status={status} />
      ) : section === 'profile' ? (
        <ProfileSection
          workspaceId={workspaceId}
          bot={bot}
          name={name}
          status={status}
          saved={settings.profile}
          disabled={!canSetUp}
          onChanged={onChanged}
        />
      ) : (
        <SettingsSection section={section} workspaceId={workspaceId} bot={bot} name={name} status={status} saved={settings} canSetUp={canSetUp} />
      )}
      {unsaved && <LeaveGuard onLeave={discardAll} />}
    </div>
  );
}

/** The messages or the menu: two views of the same settings, saved together. */
function SettingsSection({ section, workspaceId, bot, name, status, saved, canSetUp }: {
  section: 'messages' | 'menu';
  workspaceId: string;
  bot: BotProviderDescriptor;
  name: string;
  status: TelegramStatus;
  saved: TelegramSettings;
  canSetUp: boolean;
}) {
  const form = useSettingsForm({ workspaceId, provider: bot.id, name, saved, defaults: status.defaults });
  const Section = section === 'menu' ? MenuSection : MessagesSection;
  return (
    <>
      <Section
        bot={bot}
        name={name}
        status={status}
        form={form}
        aiFirst={form.values.handlingMode === 'ai_first' && status.aiAvailable !== false}
        disabled={!canSetUp || form.saving}
      />
      {canSetUp && <SaveBar dirty={form.dirty} saving={form.saving} problem={form.problem} onSave={form.save} onDiscard={form.discard} />}
    </>
  );
}
