/**
 * Build & ship: the end-to-end procedure from an empty Apple Developer account
 * to a submitted build, and the commands that build the native app
 * (ios/Webyar) on a Mac — the edition's own app: the `Webyar` scheme in Iran,
 * `Respok` in the International edition (nativeBuild.ts).
 *
 * The Xcode project is generated from ios/Webyar/project.yml by
 * XcodeGen and is not committed; the version and build number go in on the
 * archive's command line, taken here from the Release tab.
 */
import { useState } from 'react';
import { Check, Copy, Terminal, ListOrdered } from 'lucide-react';
import { AdminPanel } from '@/components/admin/AdminUi';
import { Button } from '@/components/ui/button';
import { useTranslation, type TranslationKey } from '@/i18n';
import { useEdition } from '@/hooks/useEdition';
import { SettingsSection, CodeBlock } from '@/components/admin/settings/SettingsFields';
import type { MobileAppSettings } from '@/hooks/useMobileApp';
import { iosBuildCommands } from './nativeBuild';
import { useIosProjectText } from './useIosProjectText';

/** The ordered procedure; the copy for each step lives in i18n. */
const STEPS = [
  'appleAccount', 'identifier', 'capabilities', 'apnsKey',
  'appStoreConnect', 'configure', 'build', 'archive', 'upload', 'testflight', 'submit',
] as const;

export function MobileBuildGuideTab({ settings }: { settings: MobileAppSettings }) {
  const { t } = useTranslation();
  const { edition } = useEdition();
  const commands = iosBuildCommands(settings, edition).join('\n');
  const ios = useIosProjectText();

  return (
    <div className="space-y-4">
      <AdminPanel
        icon={ListOrdered}
        title={t('admin.mobileApp.buildGuide.title')}
        description={t('admin.mobileApp.buildGuide.subtitle')}
      >
        <ol className="relative space-y-5">
          {STEPS.map((step, index) => (
            <li key={step} className="relative flex gap-3">
              {index < STEPS.length - 1 && (
                <span className="absolute bottom-[-1.25rem] start-3.5 top-8 w-px bg-border" aria-hidden />
              )}
              <span className="relative flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-primary/10 text-xs font-bold text-primary tabular-nums">
                {index + 1}
              </span>
              <div className="min-w-0 flex-1 pt-0.5">
                <p className="text-sm font-semibold">
                  {t(`admin.mobileApp.buildGuide.steps.${step}.title` as TranslationKey)}
                </p>
                <p className="mt-0.5 whitespace-pre-line text-xs text-muted-foreground [overflow-wrap:anywhere]">
                  {t(`admin.mobileApp.buildGuide.steps.${step}.body` as TranslationKey, ios)}
                </p>
              </div>
            </li>
          ))}
        </ol>
      </AdminPanel>

      <SettingsSection
        icon={Terminal}
        heading={t('admin.mobileApp.buildGuide.commands')}
        caption={t('admin.mobileApp.buildGuide.commandsHint')}
        action={<CopyButton value={commands} />}
      >
        <CodeBlock value={commands} />
      </SettingsSection>
    </div>
  );
}

function CopyButton({ value }: { value: string }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  return (
    <Button
      size="sm"
      variant="outline"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1800);
        } catch {
          // Clipboard is unavailable over plain HTTP; the text is on screen
          // and selectable either way, so this is not worth an error toast.
        }
      }}
    >
      {copied ? <Check className="me-1.5 h-3.5 w-3.5" /> : <Copy className="me-1.5 h-3.5 w-3.5" />}
      {copied ? t('admin.mobileApp.common.copied') : t('admin.mobileApp.common.copy')}
    </Button>
  );
}
