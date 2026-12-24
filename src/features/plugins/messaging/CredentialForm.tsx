/**
 * What a messenger is connected with, pasted from its own dashboard: a bot
 * token, or Meta's numbers and keys. The shape of every value is checked
 * before it is sent, with a sentence that says what is wrong; the provider
 * has the last word (useBotConnect.ts).
 *
 * Nothing typed here is lost by a refusal, and nothing outlives the form: a
 * secret is kept neither in the query cache nor in the browser.
 */
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Loader2, Plug } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useTranslation, type TranslationKey } from '@/i18n';
import type { BotCredentialInput, BotProviderId } from '@/lib/plugins-api';
import { botProvider } from '../../../../shared/channels/botProviders';
import { GuideText } from '../GuideText';
import { ConnectField, Notice } from '../ui';
import { RefusalNotice } from './RefusalNotice';
import { pastedValue, useFirstWrong, useTyped, type Typed } from './typed';
import type { BotConnect } from './useBotConnect';

interface CredentialField {
  /** The name the server reads it by (server/routes/plugins.ts), and of its texts. */
  key: string;
  valid: (value: string) => boolean;
  secret?: boolean;
  optional?: boolean;
  recommended?: boolean;
  numeric?: boolean;
  maxLength: number;
}

const isId = (value: string) => /^\d{5,64}$/.test(value);
const isAccessToken = (value: string) => /^[\x21-\x7e]{20,512}$/.test(value);
// Beside the secret stands the App ID, digits only: a frequent mix-up that
// would have Meta's messages refused without a word.
const isAppSecret = (value: string) => /^[0-9a-z]{16,256}$/i.test(value) && !/^\d+$/.test(value);

function fieldsOf(provider: BotProviderId): readonly CredentialField[] {
  const bot = botProvider(provider);
  switch (bot.credentialKind) {
    case 'whatsapp_cloud':
      return [
        { key: 'phone_number_id', valid: isId, numeric: true, maxLength: 64 },
        { key: 'business_account_id', valid: isId, numeric: true, maxLength: 64 },
        { key: 'access_token', valid: isAccessToken, secret: true, maxLength: 512 },
        { key: 'app_secret', valid: isAppSecret, secret: true, optional: true, recommended: true, maxLength: 256 },
        { key: 'pin', valid: (value) => /^\d{6}$/.test(value), secret: true, optional: true, numeric: true, maxLength: 6 },
      ];
    case 'instagram_graph':
      return [
        { key: 'ig_account_id', valid: isId, numeric: true, maxLength: 64 },
        { key: 'access_token', valid: isAccessToken, secret: true, maxLength: 512 },
        { key: 'page_id', valid: isId, optional: true, numeric: true, maxLength: 64 },
        { key: 'app_secret', valid: isAppSecret, secret: true, optional: true, recommended: true, maxLength: 256 },
      ];
    default:
      return [{ key: 'bot_token', valid: (value) => value.length <= 200 && bot.tokenPattern.test(value), secret: true, maxLength: 200 }];
  }
}

export function CredentialForm({ provider, name, connect, submitLabel, typed, disabled = false, onConnected }: {
  provider: BotProviderId;
  name: string;
  connect: BotConnect;
  submitLabel: string;
  typed?: Typed;
  disabled?: boolean;
  onConnected?: () => void;
}) {
  const { t } = useTranslation();
  const fields = fieldsOf(provider);
  const own = useTyped();
  const [values, setValues] = typed ?? own;
  const [checked, setChecked] = useState(false);
  const { form, toFirstWrong } = useFirstWrong();

  const valueOf = (field: CredentialField) => pastedValue(values[field.key] ?? '');
  const problemOf = (field: CredentialField): string | null => {
    const value = valueOf(field);
    if (!value) return field.optional ? null : t('plugins.field.required');
    return field.valid(value) ? null : t(`plugins.${provider}.field.${field.key}.wrong` as TranslationKey);
  };

  const busy = connect.step !== 'idle';
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || disabled) return;
    setChecked(true);
    if (fields.some(problemOf)) {
      toFirstWrong();
      return;
    }
    const credential = Object.fromEntries(fields.filter(valueOf).map((field) => [field.key, valueOf(field)]));
    if (await connect.connect(credential as BotCredentialInput[BotProviderId])) onConnected?.();
  };

  return (
    <form ref={form} noValidate onSubmit={(event) => void submit(event)} className="space-y-4">
      <ConnectProgress name={name} connect={connect} />
      {fields.map((field) => (
        <ConnectField
          key={field.key}
          label={t(`plugins.${provider}.field.${field.key}.label` as TranslationKey)}
          hint={<GuideText>{t(`plugins.${provider}.field.${field.key}.hint` as TranslationKey)}</GuideText>}
          error={checked ? problemOf(field) : null}
          value={values[field.key] ?? ''}
          onChange={(value) => setValues((current) => ({ ...current, [field.key]: value }))}
          secret={field.secret}
          optional={field.optional}
          recommended={field.recommended}
          inputMode={field.numeric ? 'numeric' : undefined}
          maxLength={field.maxLength}
          disabled={busy || disabled}
        />
      ))}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Button type="submit" disabled={busy || disabled}>
          {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Plug className="h-4 w-4" aria-hidden />}
          {submitLabel}
        </Button>
        <p className="min-w-0 flex-1 basis-52 text-xs leading-relaxed text-muted-foreground">{t('plugins.messenger.connect.stored')}</p>
      </div>
    </form>
  );
}

/** What a connect is doing now, or why it was refused: above the form, where the eye returns to. */
export function ConnectProgress({ name, connect }: { name: string; connect: BotConnect }) {
  const { t } = useTranslation();
  const { step, refusal } = connect;
  const place = useRef<HTMLDivElement>(null);
  const was = useRef(step);

  // The button is below a form that may be longer than a phone: the answer to it is brought into view.
  useEffect(() => {
    if (was.current === step) return;
    was.current = step;
    place.current?.scrollIntoView?.({ block: 'nearest' });
  }, [step]);

  if (step === 'idle' && !refusal) return null;
  return (
    <div ref={place} className="scroll-my-4">
      {step === 'idle' ? (
        <RefusalNotice refusal={refusal} />
      ) : (
        <Notice tone="info" busy title={t(`plugins.messenger.connect.${step}.title`, { provider: name })}>
          <p>{t(`plugins.messenger.connect.${step}.body`)}</p>
        </Notice>
      )}
    </div>
  );
}
