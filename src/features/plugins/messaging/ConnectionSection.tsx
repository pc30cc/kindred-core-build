/**
 * How a messenger is connected. Before: the set-up steps with the form
 * inside them. After: the account and its address for customers, what is
 * still open at the provider, a problem beside what puts it right, and
 * looking after the connection.
 */
import { useEffect, useRef, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Activity, ExternalLink, KeyRound, ListChecks, Loader2, LogIn, Plug, ShieldAlert, ShieldCheck, Unplug, Webhook, Wrench } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Panel, SectionHeading } from '@/features/calls/callCenterUi';
import { useTranslation, type TranslationKey } from '@/i18n';
import { formatDateTime } from '@/lib/date';
import { PluginApiError, pluginsApi, waitForOperation, type BotProviderId, type TelegramStatus } from '@/lib/plugins-api';
import { toast } from '@/lib/toast';
import { cn } from '@/lib/utils';
import { botProvider, hasManualWebhook, type BotProviderDescriptor } from '../../../../shared/channels/botProviders';
import { pluginErrorKeyOf, type PluginErrorKey } from '../../../../shared/plugins/errorCodes';
import { WEBHOOK_NOT_CONFIRMED, isPluginConnected } from '../../../../shared/plugins/state';
import { GuideList } from '../GuideText';
import { usePluginGuide } from '../guides';
import { useGuideParams } from '../guides/params';
import type { PluginPanelProps } from '../panel';
import { usePluginErrors } from '../pluginErrors';
import { SetupGuide, SetupSteps } from '../SetupGuide';
import { ConfirmDialog, CopyField, EndingButton, FactList } from '../ui';
import { useFocusReturn } from '../useFocusReturn';
import { CheckResult } from './CheckResult';
import { ConnectProgress, CredentialForm } from './CredentialForm';
import { accountLabel, accountLink, webhookWorks } from './messenger';
import { RefusalNotice } from './RefusalNotice';
import { useTyped } from './typed';
import { statusAfter, useBotConnect, type BotConnect } from './useBotConnect';
import { WebhookAddress } from './WebhookAddress';
import { XCallbackAddress, XSignIn } from './XSignIn';

type SectionProps = Omit<PluginPanelProps, 'section'> & { name: string; status: TelegramStatus };
type ViewProps = SectionProps & { bot: BotProviderDescriptor; connect: BotConnect };

export function ConnectionSection(props: SectionProps) {
  const { workspaceId, plugin, name, status, finishing, onChanged } = props;
  const bot = botProvider(plugin.id);
  const connected = isPluginConnected(plugin.state);
  // Here, above both views: a connect that succeeds changes the view while it is still being finished.
  const connect = useBotConnect({
    workspaceId,
    provider: bot.id,
    name,
    connected,
    // The page waits for the one it came back with, and says how it went.
    runningOperationId: finishing ? null : status.connecting?.operationId ?? null,
    onChanged,
  });

  // It was connected while nobody was here: the status, read with this section, knows it before the page does.
  const behind = !connected && !finishing && connect.step === 'idle' && status.integration?.status === 'connected';
  useEffect(() => {
    if (behind) void onChanged();
  }, [behind, onChanged]);

  const View = connected ? Connected : SetUp;
  return <View {...props} bot={bot} connect={connect} />;
}

/** X is connected on its own sign-in page; the others with what their dashboard shows. */
const signsInThere = (bot: BotProviderDescriptor) => bot.credentialKind === 'x_dm';

function SetUp({ workspaceId, name, status, canSetUp, finishing, refused, bot, connect }: ViewProps) {
  const { t } = useTranslation();
  const { words } = usePluginErrors(name);
  const params = useGuideParams(bot.id);
  // The steps are drawn anew around the form when the guide arrives.
  const typed = useTyped();
  const integration = status.integration;
  // An attempt that failed while nobody was looking; the page itself speaks of the one it came back with.
  const missed = finishing || refused ? null : integration?.lastErrorCode;
  const progress = { ...connect, refusal: connect.refusal ?? (missed ? words(missed) : null) };

  return (
    <SetupGuide
      pluginId={bot.id}
      params={params}
      done={{ webhook: webhookWorks(integration) }}
      slots={
        signsInThere(bot)
          ? {
              address: <XCallbackAddress signIn={status.signIn} />,
              connect: (
                <div className="space-y-4">
                  <ConnectProgress name={name} connect={progress} />
                  <XSignIn
                    workspaceId={workspaceId}
                    name={name}
                    signIn={status.signIn}
                    typed={typed}
                    disabled={!canSetUp || finishing || connect.step !== 'idle'}
                  />
                </div>
              ),
            }
          : {
              connect: (
                <CredentialForm
                  provider={bot.id as BotProviderId}
                  name={name}
                  connect={progress}
                  submitLabel={t('plugins.messenger.connect.submit')}
                  typed={typed}
                  disabled={!canSetUp}
                />
              ),
              webhook: hasManualWebhook(bot.id) && <WebhookAddress integration={integration} />,
            }
      }
    />
  );
}

/** Problems the owner puts right with a new credential, and those we put right ourselves; any other is checked first. */
const NEEDS_CREDENTIAL: ReadonlySet<PluginErrorKey> = new Set<PluginErrorKey>([
  'credential_rejected', 'invalid_token', 'invalid_credentials', 'permission_missing', 'number_not_registered',
  'instagram_login_token', 'invalid_signature', 'x_access_withdrawn', 'x_keys_retiring', 'x_dm_permission_missing',
]);
const NEEDS_REPAIR: ReadonlySet<PluginErrorKey> = new Set<PluginErrorKey>(['account_not_subscribed', 'webhook_failed']);

/** Without a connection it fails at once and says so, instead of being carried out by itself long after. */
const ALWAYS = { networkMode: 'always' } as const;

function Connected({ workspaceId, plugin, name, status, canSetUp, finishing, onChanged, bot, connect }: ViewProps) {
  const { t, dir } = useTranslation();
  const { words, toastError } = usePluginErrors(name);
  const [replacing, setReplacing] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const focusReturn = useFocusReturn();
  const integration = status.integration;
  const account = plugin.accounts[0];
  // The plan no longer has it: nothing but disconnecting is left. While only the
  // platform takes no new connections, what is connected is looked after as before.
  const stopped = plugin.state === 'stopped';

  const check = useMutation({
    ...ALWAYS,
    mutationFn: () => pluginsApi.telegramDiagnostics(workspaceId, bot.id),
    onSettled: () => void onChanged(),
  });
  const repair = useMutation({
    ...ALWAYS,
    mutationFn: async () => {
      const result = await pluginsApi.telegramReconnect(workspaceId, bot.id);
      if (!('pending' in result)) return;
      const operation = await waitForOperation(workspaceId, result.operationId);
      if (operation.status !== 'succeeded') throw new PluginApiError(operation.errorCode ?? 'worker_pending', 0);
    },
    onSuccess: () => {
      check.reset();
      toast.success(t('plugins.messenger.care.repaired', { provider: name }));
    },
    onError: toastError,
    onSettled: () => void onChanged(),
  });
  const disconnect = useMutation({
    ...ALWAYS,
    mutationFn: async () => {
      try {
        await pluginsApi.telegramDisconnect(workspaceId, bot.id);
      } catch (error) {
        const now = await statusAfter(error, workspaceId, bot.id);
        if (!now || (now.integration && now.integration.status !== 'disconnected')) throw error;
      }
      await onChanged();
    },
    onSuccess: () => toast.success(t('plugins.messenger.disconnect.done', { provider: name })),
    onError: (error) => {
      toastError(error);
      void onChanged();
    },
    onSettled: () => setDisconnecting(false),
  });

  // The owner finishes the step in Meta's dashboard: the page's state follows.
  const receives = webhookWorks(integration);
  // Meta confirms the address before `messages` is switched on there: only the first message shows that all is done.
  const untried = hasManualWebhook(bot.id) && (!receives || (plugin.state === 'active' && !integration?.lastInboundAt));
  const received = useRef(receives);
  useEffect(() => {
    if (receives && !received.current) void onChanged();
    received.current = receives;
  }, [receives, onChanged]);

  const busy = check.isPending || repair.isPending || disconnect.isPending || finishing || connect.step !== 'idle';
  const signIn = signsInThere(bot);
  const ReplaceIcon = signIn ? LogIn : KeyRound;
  const replacement = signIn ? 'signIn' : bot.credentialKind === 'bot_token' ? 'token' : 'details';
  const replaceLabel = t(`plugins.messenger.replace.${replacement}`, { provider: name });
  const openReplacement = (open: boolean) => {
    if (connect.step === 'checking') return;
    connect.clearRefusal();
    setReplacing(open);
  };

  const problem = integration?.problem !== undefined ? integration.problem : account?.problem ?? null;
  const problemKey = pluginErrorKeyOf(problem);
  const remedy = () => {
    if (stopped || problem === WEBHOOK_NOT_CONFIRMED) return null;
    if (NEEDS_CREDENTIAL.has(problemKey)) {
      return canSetUp && <Button size="sm" disabled={busy} onClick={() => openReplacement(true)}>{replaceLabel}</Button>;
    }
    const [work, label] = NEEDS_REPAIR.has(problemKey)
      ? ([repair, t('plugins.messenger.care.repair')] as const)
      : ([check, t('plugins.messenger.care.check')] as const);
    return (
      <Button size="sm" disabled={busy} onClick={() => work.mutate()}>
        {work.isPending && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}
        {label}
      </Button>
    );
  };

  const link = accountLink(bot.id, integration?.botUsername);
  const handle = accountLabel(bot.id, integration?.botUsername, null);
  const when = (time: string | null | undefined) => (time ? formatDateTime(time) : t('plugins.page.noActivityYet'));

  return (
    <div className="space-y-4">
      {!replacing && <ConnectProgress name={name} connect={connect} />}
      {problem && <RefusalNotice tone="warning" refusal={words(problem)} action={remedy()} />}
      {untried && <OpenSteps pluginId={bot.id} integration={integration} />}

      <Panel className="space-y-5 sm:p-5">
        <SectionHeading
          wrap
          icon={Plug}
          title={t('plugins.messenger.account.title')}
          tone="success"
          action={
            link && (
              <Button asChild variant="outline" size="sm">
                <a href={link} target="_blank" rel="noopener noreferrer">
                  {t('plugins.messenger.account.open')}
                  <ExternalLink className="h-3.5 w-3.5" aria-hidden />
                </a>
              </Button>
            )
          }
        />
        <FactList
          facts={[
            handle && { label: t('plugins.page.account'), value: handle, code: true },
            integration?.botName && { label: t('plugins.messenger.account.name'), value: <bdi>{integration.botName}</bdi> },
            account?.connectedAt && { label: t('plugins.page.connectedAt'), value: formatDateTime(account.connectedAt) },
            { label: t('plugins.telegram.lastInbound'), value: when(integration?.lastInboundAt) },
            { label: t('plugins.messenger.account.lastOutbound'), value: when(integration?.lastOutboundAt) },
          ]}
        />
        {link && <CopyField label={t('plugins.messenger.account.link')} value={link} hint={t('plugins.messenger.account.linkHint')} />}
      </Panel>

      {hasManualWebhook(bot.id) && !untried && (
        <Panel className="space-y-5 sm:p-5">
          <SectionHeading wrap icon={Webhook} title={t('plugins.messenger.webhook.title')} />
          <WebhookAddress integration={integration} />
          {integration?.signatureChecked !== undefined && <SignatureLine checked={integration.signatureChecked} />}
        </Panel>
      )}

      <Panel className="space-y-4 sm:p-5">
        <SectionHeading wrap icon={Wrench} title={t('plugins.messenger.care.title')} />
        {!stopped && (
          <>
            <p className="text-sm leading-relaxed text-muted-foreground">{t('plugins.messenger.care.hint')}</p>
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" size="sm" disabled={busy} onClick={() => check.mutate()}>
                {check.isPending ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Activity className="h-4 w-4" aria-hidden />}
                {t('plugins.messenger.care.check')}
              </Button>
              <Button variant="outline" size="sm" disabled={busy} onClick={() => repair.mutate()}>
                {repair.isPending ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Wrench className="h-4 w-4" aria-hidden />}
                {t('plugins.messenger.care.repair')}
              </Button>
              {canSetUp && (
                <Button variant="outline" size="sm" disabled={busy} onClick={() => openReplacement(true)}>
                  <ReplaceIcon className="h-4 w-4" aria-hidden />
                  {replaceLabel}
                </Button>
              )}
            </div>
            {check.error && <RefusalNotice refusal={words(check.error)} />}
            {check.data && <CheckResult result={check.data} bot={bot} name={name} words={words} />}
          </>
        )}
        <div className={cn('flex flex-wrap items-center justify-between gap-3', !stopped && 'border-t border-border/60 pt-4')}>
          <p className="min-w-0 flex-1 basis-56 text-sm leading-relaxed text-muted-foreground">
            {canSetUp ? t('plugins.messenger.disconnect.hint', { provider: name }) : t('plugins.messenger.disconnect.hintBlocked')}
          </p>
          <EndingButton size="sm" disabled={disconnect.isPending} onClick={() => setDisconnecting(true)}>
            <Unplug className="h-4 w-4" aria-hidden />
            {t('plugins.messenger.disconnect.action')}
          </EndingButton>
        </div>
      </Panel>

      <Dialog open={replacing} onOpenChange={openReplacement}>
        <DialogContent dir={dir} className="max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-lg overflow-y-auto rounded-xl" {...focusReturn}>
          <DialogHeader className="text-start">
            <DialogTitle className="leading-snug">{replaceLabel}</DialogTitle>
            <DialogDescription className="leading-relaxed">
              {t(`plugins.messenger.replace.${replacement}Hint`, { provider: name })}
              {plugin.state === 'paused' && (
                <span className="mt-1.5 block text-foreground">{t('plugins.messenger.replace.switchesOn', { provider: name })}</span>
              )}
            </DialogDescription>
          </DialogHeader>
          {signIn ? (
            <XSignIn workspaceId={workspaceId} name={name} signIn={status.signIn} withAddress />
          ) : (
            <CredentialForm
              provider={bot.id as BotProviderId}
              name={name}
              connect={connect}
              submitLabel={t('plugins.messenger.replace.submit')}
              onConnected={() => {
                // It spoke of the credential of before.
                check.reset();
                setReplacing(false);
              }}
            />
          )}
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={disconnecting}
        onOpenChange={setDisconnecting}
        title={t('plugins.messenger.disconnect.title', { provider: name })}
        description={t('plugins.messenger.disconnect.body', { provider: name })}
        confirmLabel={t('plugins.messenger.disconnect.action')}
        cancelLabel={t('plugins.messenger.disconnect.cancel')}
        destructive
        busy={disconnect.isPending}
        onConfirm={() => disconnect.mutate()}
      >
        <GuideList
          items={[
            ...(canSetUp ? [] : [t('plugins.messenger.disconnect.hintBlocked')]),
            t('plugins.messenger.disconnect.secret'),
            t('plugins.messenger.disconnect.kept'),
            t(`plugins.${bot.id}.afterDisconnect` as TranslationKey),
          ]}
        />
      </ConfirmDialog>
    </div>
  );
}

/** What is still open: the address to enter in the owner's Meta app, and what the guide says after it, the test. */
function OpenSteps({ pluginId, integration }: { pluginId: string; integration: TelegramStatus['integration'] }) {
  const { t } = useTranslation();
  const { guide } = usePluginGuide(pluginId, useGuideParams(pluginId));
  const address = <WebhookAddress integration={integration} />;
  const from = guide ? guide.steps.findIndex((step) => step.slot === 'webhook') : -1;
  const confirmed = webhookWorks(integration);
  return (
    <Panel glow className="space-y-5 sm:p-5">
      <SectionHeading wrap icon={ListChecks} title={t(`plugins.messenger.webhook.${confirmed ? 'testTitle' : 'openTitle'}`)} tone={confirmed ? 'info' : 'warning'} />
      {from >= 0 ? <SetupSteps steps={guide.steps.slice(from)} slots={{ webhook: address }} done={{ webhook: confirmed }} /> : address}
    </Panel>
  );
}

function SignatureLine({ checked }: { checked: boolean }) {
  const { t } = useTranslation();
  const Icon = checked ? ShieldCheck : ShieldAlert;
  return (
    <p className="flex items-start gap-2 text-sm leading-relaxed text-muted-foreground">
      <Icon className={cn('mt-0.5 h-4 w-4 shrink-0', checked ? 'text-success' : 'text-warning')} aria-hidden />
      {t(checked ? 'plugins.messenger.webhook.signed' : 'plugins.messenger.webhook.unsigned')}
    </p>
  );
}
