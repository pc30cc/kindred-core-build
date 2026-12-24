/**
 * The menu customers open in the chat: which entries it has, what they are
 * called, and the words around them, with the menu itself beside the fields.
 */
import type { ReactNode } from 'react';
import { LayoutList, PencilLine } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Panel, SectionHeading } from '@/features/calls/callCenterUi';
import { useWorkspacePath } from '@/hooks/useWorkspace';
import { useTranslation } from '@/i18n';
import { LOCALE_CONFIG } from '@/i18n/config';
import { SwitchRow } from '@/pages/app/ai-agent/persona/ui';
import { GuideText } from '../GuideText';
import { BotTexts } from './BotTexts';
import { MenuPreview } from './MenuPreview';
import type { SettingsSectionProps } from './MessagesSection';
import { COMMAND_ICONS, commandLimit, type CommandKey, type TextKey } from './messenger';
import { LanguageTabs, TextSetting } from './TextSetting';
import { useTextLanguage } from './useTextLanguage';

const FAQ_TEXTS: readonly TextKey[] = ['faqTitle', 'faqHint', 'faqEmpty'];
const GUIDE_TEXTS: readonly TextKey[] = ['guidesTitle', 'guidesHint', 'guidesEmpty', 'prev', 'next'];

export function MenuSection({ bot, name, form, aiFirst, disabled }: SettingsSectionProps) {
  const { t } = useTranslation();
  const language = useTextLanguage(bot);
  const locale = language.current;
  const { menu, commandLocales } = form.values;
  const texts = { bot, form, locale, disabled };
  const fields = (keys: readonly TextKey[]) => <BotTexts {...texts} texts={keys.map((key) => ({ key }))} />;

  // The first entry has no button: it is only a line of the messenger's own command list.
  const entries: CommandKey[] = [
    ...(bot.supportsCommands ? (['start'] as const) : []),
    'new',
    ...(menu.faqEnabled ? (['faq'] as const) : []),
    ...(menu.guidesEnabled ? (['guides'] as const) : []),
  ];
  const opens = aiFirst ? 'ai' : bot.dialect === 'telegram-bot' ? 'start' : 'written';
  const commandsHint = [
    t('plugins.messenger.menu.commandsHint', { provider: name }),
    language.locales.length > 1 && t('plugins.messenger.menu.commandsLanguage', { language: LOCALE_CONFIG[language.locales[0]].nativeLabel }),
  ].filter(Boolean).join(' ');

  return (
    <>
      <Panel className="space-y-4 sm:p-5">
        <SectionHeading wrap icon={LayoutList} title={t('plugins.messenger.menu.entries')} />
        <p className="text-sm leading-relaxed text-muted-foreground">
          <GuideText>{t(`plugins.messenger.menu.opens.${opens}`, { provider: name })}</GuideText>
        </p>
        <Entry link={{ to: '/knowledge-base?tab=qna', label: t('plugins.messenger.menu.faqManage') }}>
          <SwitchRow
            id="bot-menu-faq"
            label={t('plugins.messenger.menu.faq')}
            hint={t('plugins.messenger.menu.faqHint')}
            checked={menu.faqEnabled}
            disabled={disabled}
            onChange={(faqEnabled) => form.setMenu({ faqEnabled })}
          />
        </Entry>
        <Entry link={{ to: '/knowledge-base', label: t('plugins.messenger.menu.guidesManage') }}>
          <SwitchRow
            id="bot-menu-guides"
            label={t('plugins.messenger.menu.guides')}
            hint={t('plugins.messenger.menu.guidesHint')}
            checked={menu.guidesEnabled}
            disabled={disabled}
            onChange={(guidesEnabled) => form.setMenu({ guidesEnabled })}
          />
        </Entry>
        <p className="text-xs leading-relaxed text-muted-foreground">{t('plugins.messenger.menu.newAlways')}</p>
      </Panel>

      <Panel className="space-y-4 sm:p-5">
        <SectionHeading wrap icon={PencilLine} title={t('plugins.messenger.menu.words')} />
        <LanguageTabs {...language}>
          <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,19rem)]">
            <div className="min-w-0 space-y-6 max-lg:order-2">
              <Group title={t('plugins.messenger.menu.main')}>{fields(['menuTitle', 'menuHint'])}</Group>
              <Group title={t('plugins.messenger.menu.names')} hint={bot.supportsCommands ? commandsHint : t('plugins.messenger.menu.buttonsHint', { provider: name })}>
                {entries.map((key) => (
                  <TextSetting
                    key={key}
                    id={`bot-label-${key}`}
                    label={t(`plugins.messenger.menu.label.${key}`)}
                    prefix={
                      bot.supportsCommands
                        ? <code dir="ltr" className="rounded bg-muted px-1.5 py-0.5 font-mono text-[0.85em]">/{key}</code>
                        : <span aria-hidden>{COMMAND_ICONS[key]}</span>
                    }
                    value={commandLocales[locale][key]}
                    starting={form.defaults?.commandLocales[locale][key]}
                    limit={commandLimit(bot, key)}
                    locale={locale}
                    disabled={disabled}
                    onChange={(label) => form.setLabel(locale, key, label)}
                  />
                ))}
              </Group>
              {menu.faqEnabled && <Group title={t('plugins.messenger.menu.faqPage')}>{fields(FAQ_TEXTS)}</Group>}
              {menu.guidesEnabled && <Group title={t('plugins.messenger.menu.guidesPage')}>{fields(GUIDE_TEXTS)}</Group>}
              {(menu.faqEnabled || menu.guidesEnabled) && fields(['back'])}
            </div>
            <div className="min-w-0 lg:sticky lg:top-4 lg:self-start">
              <MenuPreview bot={bot} name={name} form={form} locale={locale} />
            </div>
          </div>
        </LanguageTabs>
      </Panel>
    </>
  );
}

/** An entry of the menu, and the page its content is written on. */
function Entry({ link, children }: { link: { to: string; label: string }; children: ReactNode }) {
  const workspacePath = useWorkspacePath();
  return (
    <div className="space-y-1.5">
      {children}
      <Link to={workspacePath(link.to)} className="inline-block px-1 text-xs font-medium text-primary underline-offset-4 hover:underline">
        {link.label}
      </Link>
    </div>
  );
}

function Group({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="space-y-4" aria-label={title}>
      <div className="space-y-1">
        <h4 className="text-sm font-semibold text-foreground">{title}</h4>
        {hint && <p className="text-xs leading-relaxed text-muted-foreground">{hint}</p>}
      </div>
      {children}
    </section>
  );
}
