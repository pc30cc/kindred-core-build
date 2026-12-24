/**
 * Connecting X: on X's own sign-in page, through the owner's own app at X.
 * This sends the browser there; the plugin's page finishes the connect when
 * it comes back (useConsentReturn.ts).
 */
import { useEffect, useState, type FormEvent } from 'react';
import { ExternalLink, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useTranslation } from '@/i18n';
import { pluginsApi, type TelegramStatus } from '@/lib/plugins-api';
import { usePluginErrors, type PluginErrorWords } from '../pluginErrors';
import { GuideText } from '../GuideText';
import { ConnectField, CopyField, Notice } from '../ui';
import { RefusalNotice } from './RefusalNotice';
import { pastedValue, useFirstWrong, useTyped, type Typed } from './typed';

/** The address X sends the browser back to: the owner enters it in their app there. */
export function XCallbackAddress({ signIn }: { signIn: TelegramStatus['signIn'] }) {
  const { t } = useTranslation();
  if (!signIn?.callbackUrl) return <Notice tone="neutral" title={t('plugins.x.address.notReady')} />;
  return <CopyField label={t('plugins.x.address.label')} value={signIn.callbackUrl} hint={<GuideText>{t('plugins.x.address.hint')}</GuideText>} />;
}

export function XSignIn({ workspaceId, name, signIn, typed, disabled = false, withAddress = false }: {
  workspaceId: string;
  name: string;
  signIn: TelegramStatus['signIn'];
  typed?: Typed;
  disabled?: boolean;
  /** Show the callback address with the fields; the set-up steps have it in a step of its own. */
  withAddress?: boolean;
}) {
  const { t } = useTranslation();
  const { words } = usePluginErrors(name);
  const storedApp = signIn?.clientId ?? null;
  const [anotherApp, setAnotherApp] = useState(false);
  const own = useTyped();
  const [{ clientId = '', clientSecret = '' }, setValues] = typed ?? own;
  const enter = (key: string) => (value: string) => setValues((current) => ({ ...current, [key]: value }));
  const [checked, setChecked] = useState(false);
  const { form, toFirstWrong } = useFirstWrong();
  const [leaving, setLeaving] = useState(false);
  const [refusal, setRefusal] = useState<PluginErrorWords | null>(null);

  // Back from X without signing in: the browser may show this page as it was left, still busy.
  useEffect(() => {
    const onShow = (event: PageTransitionEvent) => event.persisted && setLeaving(false);
    window.addEventListener('pageshow', onShow);
    return () => window.removeEventListener('pageshow', onShow);
  }, []);

  const enterApp = !storedApp || anotherApp;
  const app = { clientId: pastedValue(clientId), clientSecret: pastedValue(clientSecret) };
  const problemOf = (value: string): string | null => {
    if (!value) return t('plugins.field.required');
    return /^[\x21-\x7e]{8,512}$/.test(value) ? null : t('plugins.x.field.wrong');
  };
  const ready = !enterApp || (!problemOf(app.clientId) && !problemOf(app.clientSecret));

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (leaving || disabled) return;
    if (!ready) {
      setChecked(true);
      toFirstWrong();
      return;
    }
    setRefusal(null);
    setLeaving(true);
    try {
      const { url } = await pluginsApi.startXSignIn(workspaceId, enterApp ? app : undefined);
      window.location.assign(url);
    } catch (error) {
      setRefusal(words(error));
      setLeaving(false);
    }
  };

  return (
    <form ref={form} noValidate onSubmit={(event) => void submit(event)} className="space-y-4">
      {refusal && <RefusalNotice refusal={refusal} />}
      {storedApp && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border/70 bg-muted/30 p-3">
          <div className="min-w-0">
            <p className="text-sm font-medium text-foreground">{t('plugins.x.storedApp')}</p>
            <p className="mt-0.5 break-all font-mono text-xs text-muted-foreground">
              <span dir="ltr" data-latin-digits>{storedApp}</span>
            </p>
          </div>
          <Button type="button" variant="ghost" size="sm" disabled={leaving || disabled} onClick={() => setAnotherApp(!anotherApp)}>
            {t(anotherApp ? 'plugins.x.savedApp' : 'plugins.x.anotherApp')}
          </Button>
        </div>
      )}
      {enterApp && (
        <>
          {withAddress && <XCallbackAddress signIn={signIn} />}
          <ConnectField
            label={t('plugins.x.field.clientId.label')}
            hint={<GuideText>{t('plugins.x.field.clientId.hint')}</GuideText>}
            error={checked ? problemOf(app.clientId) : null}
            value={clientId}
            onChange={enter('clientId')}
            maxLength={512}
            disabled={leaving || disabled}
          />
          <ConnectField
            label={t('plugins.x.field.clientSecret.label')}
            hint={<GuideText>{t('plugins.x.field.clientSecret.hint')}</GuideText>}
            error={checked ? problemOf(app.clientSecret) : null}
            value={clientSecret}
            onChange={enter('clientSecret')}
            secret
            maxLength={512}
            disabled={leaving || disabled}
          />
        </>
      )}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Button type="submit" disabled={leaving || disabled}>
          {leaving ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <ExternalLink className="h-4 w-4" aria-hidden />}
          {t(leaving ? 'plugins.x.opening' : 'plugins.x.continue')}
        </Button>
        <p className="min-w-0 flex-1 basis-52 text-xs leading-relaxed text-muted-foreground">{t('plugins.x.continueHint')}</p>
      </div>
    </form>
  );
}
