/**
 * Who answers a messenger's customers first, what they read when nobody is
 * available, and the texts of both. Every text here is really sent
 * (server/services/channels/telegram/runtime.ts).
 */
import { Bot, MessageSquareText, Moon } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { Panel, SectionHeading } from '@/features/calls/callCenterUi';
import { useWorkspacePath } from '@/hooks/useWorkspace';
import { useTranslation } from '@/i18n';
import type { TelegramStatus } from '@/lib/plugins-api';
import { ChoiceList, SwitchRow } from '@/pages/app/ai-agent/persona/ui';
import type { BotProviderDescriptor } from '../../../../shared/channels/botProviders';
import { Notice } from '../ui';
import { BotTexts } from './BotTexts';
import { LanguageTabs } from './TextSetting';
import type { SettingsForm } from './useSettingsForm';
import { useTextLanguage } from './useTextLanguage';

export interface SettingsSectionProps {
  bot: BotProviderDescriptor;
  name: string;
  status: TelegramStatus;
  form: SettingsForm;
  /** The AI assistant is chosen, and may be, to answer before the team. */
  aiFirst: boolean;
  disabled: boolean;
}

export function MessagesSection(props: SettingsSectionProps) {
  const { bot, name, form, aiFirst, disabled } = props;
  const { t } = useTranslation();
  const language = useTextLanguage(bot);
  const { menu } = form.values;

  const hasMenu = bot.keyboardStyle !== 'none';
  const locked = hasMenu && menu.lockWhenOffline;
  const saysAway = menu.offlineNoticeEnabled || locked;
  const texts = { bot, form, locale: language.current, disabled };

  return (
    <>
      <WhoAnswers {...props} />

      <Panel className="space-y-4 sm:p-5">
        <SectionHeading wrap icon={Moon} title={t('plugins.messenger.away.title')} />
        <p className="text-sm leading-relaxed text-muted-foreground">{t('plugins.messenger.away.hint')}</p>
        <SwitchRow
          id="bot-away"
          label={t('plugins.messenger.away.notice')}
          hint={t('plugins.messenger.away.noticeHint')}
          checked={saysAway}
          disabled={disabled}
          onChange={(on) => form.setMenu(on ? { offlineNoticeEnabled: true } : { offlineNoticeEnabled: false, lockWhenOffline: false })}
        />
        {hasMenu && saysAway && (
          <SwitchRow
            id="bot-away-closed"
            label={t('plugins.messenger.away.closed')}
            hint={t('plugins.messenger.away.closedHint', { provider: name })}
            checked={locked}
            disabled={disabled}
            onChange={(lockWhenOffline) => form.setMenu({ lockWhenOffline })}
          />
        )}
      </Panel>

      {(hasMenu || saysAway) && (
        <Panel className="space-y-4 sm:p-5">
          <SectionHeading wrap icon={MessageSquareText} title={t('plugins.messenger.text.title')} />
          <LanguageTabs {...language}>
            <div className="space-y-5">
              {hasMenu && (
                <BotTexts
                  {...texts}
                  texts={[{ key: 'welcome', hint: t(`plugins.messenger.text.welcomeHint.${aiFirst ? 'ai' : bot.dialect === 'telegram-bot' ? 'start' : 'written'}`) }]}
                />
              )}
              {saysAway && (
                <BotTexts
                  {...texts}
                  texts={[
                    { key: locked ? 'offlineLocked' : 'offlineNotice' },
                    ...(bot.keyboardStyle === 'telegram' ? [{ key: 'offlineInputHint', hint: t('plugins.messenger.text.offlineInputHintHint') } as const] : []),
                  ]}
                />
              )}
              {hasMenu && (
                <section className="space-y-5 border-t border-border/60 pt-5" aria-labelledby="bot-departments">
                  <div className="space-y-1">
                    <h4 id="bot-departments" className="text-sm font-semibold text-foreground">{t('plugins.messenger.text.departments')}</h4>
                    <p className="text-xs leading-relaxed text-muted-foreground">{t('plugins.messenger.text.departmentsHint')}</p>
                  </div>
                  <BotTexts
                    {...texts}
                    texts={[
                      { key: 'deptTitle' },
                      { key: 'deptHint' },
                      { key: 'deptConfirmed', hint: t('plugins.messenger.text.deptConfirmedHint', { mark: '{department}' }) },
                      { key: 'deptChange' },
                    ]}
                  />
                </section>
              )}
            </div>
          </LanguageTabs>
        </Panel>
      )}
    </>
  );
}

function WhoAnswers({ name, status, form, aiFirst, disabled }: SettingsSectionProps) {
  const { t } = useTranslation();
  const workspacePath = useWorkspacePath();
  const reason = silenceOf(status, aiFirst);

  return (
    <Panel className="space-y-4 sm:p-5">
      <SectionHeading wrap icon={Bot} title={t('plugins.messenger.ai.title')} />
      <ChoiceList
        id="bot-answers"
        label={t('plugins.messenger.ai.title')}
        columns={2}
        value={aiFirst ? 'ai_first' : 'human_only'}
        disabled={disabled || status.aiAvailable === false}
        onChange={form.setHandlingMode}
        options={[
          { value: 'human_only', title: t('plugins.messenger.ai.team'), hint: t('plugins.messenger.ai.teamHint') },
          { value: 'ai_first', title: t('plugins.messenger.ai.assistant'), hint: t('plugins.messenger.ai.assistantHint') },
        ]}
      />
      {reason && (
        <Notice
          tone={reason === 'plan' || reason === 'offlineOnly' ? 'info' : 'warning'}
          title={t(`plugins.messenger.ai.silent.${reason}.title`, { provider: name })}
          action={
            reason !== 'platform' && (
              <Button asChild variant="outline" size="sm">
                <Link to={workspacePath(reason === 'plan' ? '/billing' : '/ai-agent/behavior')}>
                  {t(reason === 'plan' ? 'plugins.notice.plans' : 'plugins.messenger.ai.settings')}
                </Link>
              </Button>
            )
          }
        >
          <p>{t(`plugins.messenger.ai.silent.${reason}.body`)}</p>
        </Notice>
      )}
    </Panel>
  );
}

/** Why the AI assistant does not answer here, or not always, though it could be chosen; null when it does. */
function silenceOf(status: TelegramStatus, aiFirst: boolean): 'plan' | 'platform' | 'off' | 'suggests' | 'offlineOnly' | null {
  const agent = status.aiAgent;
  if (agent?.platformReason === 'ai_assistant_plan_required') return 'plan';
  if (status.aiAvailable === false) return 'platform';
  if (!aiFirst || !agent) return null;
  if (!agent.platformAllowed) return 'platform';
  if (!agent.agentEnabled) return 'off';
  if (agent.agentMode === 'suggest_only') return 'suggests';
  return agent.agentMode === 'auto_reply_when_offline' ? 'offlineOnly' : null;
}
