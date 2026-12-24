/**
 * Telegram configuration — full-page panels (no dialog).
 *
 * The bot token is WRITE-ONLY: it is submitted once and never returned by the
 * API, so this component never renders a stored value — only `hasToken`.
 *
 * Rendered one `section` at a time so the parent page owns the tab strip:
 *   connection — token, webhook, health, diagnostics, lifecycle actions
 *   branding   — bot name / descriptions / photo, applied to Telegram on demand
 *   messages   — localized replies, slash-command labels, who answers first
 *
 * Three lifecycle actions stay distinct, because conflating them is how
 * integrations silently break:
 *   connect     — submit a (new) token, verify it, register the webhook
 *   reconnect   — re-register the webhook with the STORED token (repairs drift)
 *   disconnect  — remove the provider webhook and the stored token, keep history
 */

import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useWorkspacePath } from '@/hooks/useWorkspace';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Separator } from '@/components/ui/separator';
import { Skeleton } from '@/components/ui/skeleton';
import { ReadPending } from '@/components/common/ReadPending';
import { Switch } from '@/components/ui/switch';
import { toast } from '@/hooks/use-toast';
import { useTranslation } from '@/i18n';
import { pluginsApi, type BotOperationPending } from '@/lib/plugins-api';
import { storageUpload } from '@/lib/api';
import { formatDateTime } from '@/lib/date';
import { usePlatformRegion } from '@/hooks/usePlatformRegion';
import { findBotProvider } from '../../../shared/channels/botProviders';
import {
  AlertCircle,
  CheckCircle2,
  BookOpen,
  HelpCircle,
  Loader2,
  Trash2,
  PlugZap,
  RefreshCw,
  Stethoscope,
  Upload,
  Bot,
  MoonStar,
  Lock,
} from 'lucide-react';


export type TelegramPanelSection = 'connection' | 'branding' | 'messages' | 'menu';

type CommandKey = 'start' | 'new' | 'faq' | 'guides';
const COMMAND_KEYS: CommandKey[] = ['start', 'new', 'faq', 'guides'];

/** Conversational replies the bot sends on its own. */
const REPLY_KEYS = ['welcome', 'offline', 'fallback', 'offlineNotice', 'offlineLocked', 'offlineInputHint'] as const;
/** Menu / screen chrome — every visible string is operator-authored. */
const CHROME_KEYS = [
  'menuTitle', 'menuHint', 'back',
  'faqTitle', 'faqHint', 'faqEmpty',
  'guidesTitle', 'guidesHint', 'guidesEmpty',
  'prev', 'next',
  'deptTitle', 'deptHint', 'deptConfirmed', 'deptChange',
] as const;
type MessageKey = (typeof REPLY_KEYS)[number] | (typeof CHROME_KEYS)[number];
const emptyMessages = () =>
  Object.fromEntries([...REPLY_KEYS, ...CHROME_KEYS].map((k) => [k, ''])) as Record<MessageKey, string>;
const EMPTY_COMMANDS: Record<CommandKey, string> = {
  start: '', new: '', faq: '', guides: '',
};

/** Locales the Telegram bot copy can ever be authored in. */
const TELEGRAM_LOCALES = ['en', 'fa', 'tr'] as const;

/** Maps machine reasons from the API to localized, actionable copy. */
function connectErrorKey(code: string | null | undefined): string {
  switch (code) {
    case 'duplicate_bot':
      return 'plugins.telegram.error.duplicateBot';
    case 'invalid_token':
    case 'get_me_failed':
      return 'plugins.telegram.error.invalidToken';
    case 'not_configured':
    case 'channels_not_configured':
      return 'plugins.telegram.error.notConfigured';
    case 'encryption_not_configured':
    case 'credential_store_failed':
      return 'plugins.telegram.error.encryptionNotConfigured';
    case 'webhook_rejected':
    case 'set_webhook_failed':
      return 'plugins.telegram.error.webhookRejected';
    case 'verification_failed':
    case 'get_webhook_info_failed':
    case 'webhook_url_mismatch':
    case 'webhook_provider_error':
      return 'plugins.telegram.error.verificationFailed';
    default:
      return 'plugins.telegram.connectFailed';
  }
}

const EMPTY_LOCALES: Record<'en' | 'fa' | 'tr', Record<MessageKey, string>> = {
  en: emptyMessages(),
  fa: emptyMessages(),
  tr: emptyMessages(),
};

/** A refused request, or how a waiting one failed. */
type BotError = { code?: string | null; message?: string | null };

export function TelegramConfigPanel({
  workspaceId,
  section,
  // Bale speaks the Telegram Bot API, so this one panel drives both bots.
  provider = 'telegram',
}: {
  workspaceId: string;
  section: TelegramPanelSection;
  provider?: 'telegram' | 'bale' | 'whatsapp' | 'instagram' | 'x';
}) {

  const { t } = useTranslation();
  const qc = useQueryClient();
  /** Human-readable provider name so toasts never say "Telegram" for Bale. */
  const providerLabel = t(`plugins.${provider}.name` as never) || (provider === 'bale' ? 'Bale' : 'Telegram');
  /**
   * Capability, never a provider id: Bale exposes no `setMyName` /
   * `setMyDescription`, so pushing branding to it is impossible — only the
   * command menu can be published there.
   */
  const supportsBotProfile = findBotProvider(provider)?.supportsBotProfile !== false;
  /**
   * WhatsApp Cloud is credentialled with a phone number id + permanent access
   * token, and its callback URL is registered in the Meta app dashboard — the
   * platform can only SHOW the URL and verify token.
   */
  const descriptor = findBotProvider(provider);
  const isCloudApi = descriptor?.credentialKind === 'whatsapp_cloud';
  /**
   * Instagram Messaging: IG professional account id + long-lived access
   * token, callback URL subscribed once in the Meta app dashboard.
   */
  const isInstagram = descriptor?.credentialKind === 'instagram_graph';
  /**
   * X (Twitter) DMs: OAuth 1.0a User Context — an app key/secret plus a
   * per-account access token/secret. No callback URL applies at all (the
   * Worker polls instead of receiving a webhook — `supportsPolling`).
   */
  const isX = descriptor?.credentialKind === 'x_dm';
  const managesWebhook = descriptor?.supportsWebhookRegistration !== false;
  const wsPath = useWorkspacePath();
  const [token, setToken] = useState('');
  const [appSecret, setAppSecret] = useState('');
  const [phoneNumberId, setPhoneNumberId] = useState('');
  const [businessAccountId, setBusinessAccountId] = useState('');
  const [igAccountId, setIgAccountId] = useState('');
  const [igPageId, setIgPageId] = useState('');
  const [xApiKey, setXApiKey] = useState('');
  const [xApiSecret, setXApiSecret] = useState('');
  const [xAccessTokenSecret, setXAccessTokenSecret] = useState('');
  const [diagnostics, setDiagnostics] = useState<Record<string, unknown> | null>(null);
  const [botName, setBotName] = useState('');
  const [shortDescription, setShortDescription] = useState('');
  const [description, setDescription] = useState('');
  const [photoUrl, setPhotoUrl] = useState('');
  const photoInputRef = useRef<HTMLInputElement | null>(null);
  const [photoUploading, setPhotoUploading] = useState(false);
  const [handlingMode, setHandlingMode] = useState<'human_only' | 'ai_first'>('human_only');
  const [locale, setLocale] = useState<'en' | 'fa' | 'tr'>('en');
  const [locales, setLocales] = useState(EMPTY_LOCALES);
  const [commands, setCommands] = useState<Record<CommandKey, string>>({ ...EMPTY_COMMANDS });
  const [commandLocales, setCommandLocales] = useState<Record<'en' | 'fa' | 'tr', Record<CommandKey, string>>>({
    en: { ...EMPTY_COMMANDS },
    fa: { ...EMPTY_COMMANDS },
    tr: { ...EMPTY_COMMANDS },
  });
  const [menuSettings, setMenuSettings] = useState({
    faqEnabled: false,
    guidesEnabled: false,
    offlineNoticeEnabled: true,
    lockWhenOffline: false,
  });
  const [settingsLoaded, setSettingsLoaded] = useState(false);

  // Only the languages this deployment actually speaks may be edited. On a
  // single-language platform we show that one language's fields with no picker.
  const { allowedLocales } = usePlatformRegion();
  const editableLocales = (() => {
    const scoped = TELEGRAM_LOCALES.filter((l) => (allowedLocales as string[]).includes(l));
    return scoped.length ? scoped : (['en'] as const as unknown as typeof TELEGRAM_LOCALES);
  })();

  useEffect(() => {
    if (!editableLocales.includes(locale)) setLocale(editableLocales[0]);
  }, [editableLocales.join(','), locale]); // eslint-disable-line react-hooks/exhaustive-deps


  const statusRead = useQuery({
    queryKey: ['plugins', provider, 'status', workspaceId],
    queryFn: () => pluginsApi.telegramStatus(workspaceId, provider),
    enabled: !!workspaceId,
  });

  const { data: status } = statusRead;
  const integration = status?.integration ?? null;

  /**
   * Uploads the bot avatar through the workspace storage provider and stores
   * the resulting URL. Telegram never receives this image (no `setMyPhoto`
   * exists for bots) — it is our own in-product avatar.
   */
  async function uploadPhoto(file: File) {
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
      toast({ title: t('plugins.telegram.photoInvalidType'), variant: 'destructive' });
      return;
    }
    if (file.size > 2 * 1024 * 1024) {
      toast({ title: t('plugins.telegram.photoTooLarge'), variant: 'destructive' });
      return;
    }
    setPhotoUploading(true);
    try {
      const buffer = new Uint8Array(await file.arrayBuffer());
      let binary = '';
      for (let i = 0; i < buffer.length; i += 1) binary += String.fromCharCode(buffer[i]);
      const ext = file.type === 'image/png' ? 'png' : file.type === 'image/webp' ? 'webp' : 'jpg';
      const result = await storageUpload({
        workspaceId,
        fileKey: `workspace/${workspaceId}/${provider}/bot-avatar-${Date.now()}.${ext}`,
        data: btoa(binary),
        contentType: file.type,
      });
      if (!result?.success || !result.url) throw new Error(result?.error || 'upload_failed');
      setPhotoUrl(result.url);
      toast({ title: t('plugins.telegram.photoUploaded') });
    } catch (err) {
      toast({
        title: t('plugins.telegram.photoUploadFailed'),
        description: err instanceof Error
          ? (err.message === 'unsupported_image_type' ? t('plugins.telegram.photoInvalidType') : err.message)
          : undefined,
        variant: 'destructive',
      });
    } finally {
      setPhotoUploading(false);
    }
  }

  useEffect(() => {
    if (!status?.settings || settingsLoaded) return;
    const s = status.settings;
    setPhotoUrl(s.profile.photoUrl);
    setHandlingMode(s.handlingMode);
    setLocales(s.locales);
    setCommands(s.commands);
    if (s.commandLocales) setCommandLocales(s.commandLocales);
    if (s.menu) setMenuSettings((prev) => ({ ...prev, ...s.menu }));
    setBotName((prev) => prev || s.profile.name);
    setShortDescription((prev) => prev || s.profile.shortDescription);
    setDescription((prev) => prev || s.profile.description);
    setSettingsLoaded(true);
  }, [status?.settings]); // eslint-disable-line react-hooks/exhaustive-deps

  // When AI is not available (Super Admin master switch off, or no plan
  // entitlement) the only valid answer is "operators only" — never let a
  // stale `ai_first` be re-saved from a hidden control.
  useEffect(() => {
    if (status?.aiAvailable === false) setHandlingMode('human_only');
  }, [status?.aiAvailable]);

  useEffect(() => {
    if (integration?.botName) setBotName((prev) => prev || integration.botName!);
  }, [integration?.botName]);


  const refresh = () => qc.invalidateQueries({ queryKey: ['plugins'] });

  /**
   * A request the server took in and the provider has not confirmed yet
   * (202). It is no success: what was typed stays, and the panel asks until
   * the operation settles, then says how it ended.
   */
  const [waiting, setWaiting] = useState<{ kind: 'connect' | 'reconnect' | 'profile'; operationId: string } | null>(null);
  const waitFor = (kind: 'connect' | 'reconnect' | 'profile', answer: { ok: true } | BotOperationPending): boolean => {
    if (answer.ok !== false) return false;
    setWaiting({ kind, operationId: answer.operationId });
    return true;
  };
  const operation = useQuery({
    queryKey: ['plugin-operation', provider, workspaceId, waiting?.operationId],
    queryFn: () => pluginsApi.botOperation(workspaceId, waiting!.operationId, provider),
    enabled: !!waiting,
    refetchInterval: 3000,
  });
  const settled = waiting && (operation.data?.status === 'succeeded' || operation.data?.status === 'failed') ? operation.data : null;
  useEffect(() => {
    if (!settled || !waiting) return;
    setWaiting(null);
    const error = { code: settled.reason, message: settled.details };
    const [done, failed] = ({
      connect: [onConnected, onConnectFailed],
      reconnect: [onReconnected, onReconnectFailed],
      profile: [onProfileApplied, onProfileFailed],
    } as const)[waiting.kind];
    if (settled.status === 'succeeded') {
      done();
    } else {
      failed(error);
      refresh();
    }
  }, [settled]); // eslint-disable-line react-hooks/exhaustive-deps
  const operationGone = (operation.error as { status?: number } | null)?.status === 404;
  useEffect(() => {
    // Nothing is known of it any more: the status says how the channel is.
    if (!operationGone) return;
    setWaiting(null);
    refresh();
  }, [operationGone]); // eslint-disable-line react-hooks/exhaustive-deps
  const waitingNote = waiting && (
    <p role="status" className="flex items-center gap-2 text-xs text-muted-foreground">
      <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" aria-hidden />
      {t('plugins.telegram.operationPending', { provider: providerLabel })}
    </p>
  );

  const onConnected = () => {
    setToken('');
    setAppSecret('');
    setXApiKey('');
    setXApiSecret('');
    setXAccessTokenSecret('');
    toast({ title: t('plugins.telegram.connectSuccess', { provider: providerLabel }) });
    refresh();
  };
  const onConnectFailed = (err: BotError) =>
    toast({
      variant: 'destructive',
      title: t(connectErrorKey(err?.code) as never, { provider: providerLabel }),
      description: err?.code === 'duplicate_bot' ? undefined : err?.message,
    });

  const connect = useMutation({
    mutationFn: () =>
      isX
        ? pluginsApi.xConnect(workspaceId, {
            apiKey: xApiKey.trim(),
            apiSecret: xApiSecret.trim(),
            accessToken: token.trim(),
            accessTokenSecret: xAccessTokenSecret.trim(),
          })
        : isInstagram
        ? pluginsApi.instagramConnect(workspaceId, {
            igAccountId: igAccountId.trim(),
            accessToken: token.trim(),
            pageId: igPageId.trim() || undefined,
            appSecret: appSecret.trim() || undefined,
          })
        : isCloudApi
        ? pluginsApi.whatsappConnect(workspaceId, {
            phoneNumberId: phoneNumberId.trim(),
            accessToken: token.trim(),
            businessAccountId: businessAccountId.trim() || undefined,
            appSecret: appSecret.trim() || undefined,
          })
        : pluginsApi.telegramConnect(workspaceId, token.trim(), provider),
    onSuccess: (answer) => {
      if (!waitFor('connect', answer)) onConnected();
    },
    onError: onConnectFailed,
  });

  /** Worker-offline is the one failure an operator can act on directly. */
  const failureDescription = (err: BotError) =>
    err?.code === 'channels_worker_offline'
      ? t('plugins.telegram.workerOffline')
      : err?.message;

  const runDiagnostics = useMutation({
    mutationFn: () => pluginsApi.telegramDiagnostics(workspaceId, provider),
    onSuccess: (data) => setDiagnostics(data),
    onError: (err: BotError) =>
      toast({ variant: 'destructive', title: t('plugins.error.generic'), description: failureDescription(err) }),
  });

  const onReconnected = () => {
    toast({ title: t('plugins.telegram.reconnected') });
    setDiagnostics(null);
    refresh();
  };
  const onReconnectFailed = (err: BotError) =>
    toast({ variant: 'destructive', title: t('plugins.telegram.reconnectFailed'), description: failureDescription(err) });
  const reconnect = useMutation({
    mutationFn: () => pluginsApi.telegramReconnect(workspaceId, provider),
    onSuccess: (answer) => {
      if (!waitFor('reconnect', answer)) onReconnected();
    },
    onError: onReconnectFailed,
  });


  const disconnect = useMutation({
    mutationFn: () => pluginsApi.telegramDisconnect(workspaceId, provider),
    onSuccess: () => {
      toast({ title: t('plugins.telegram.disconnected', { provider: providerLabel }) });
      setDiagnostics(null);
      refresh();
    },
    onError: (err: BotError) =>
      toast({ variant: 'destructive', title: t('plugins.error.generic'), description: err?.message }),
  });

  const saveSettings = useMutation({
    mutationFn: () =>
      pluginsApi.updateSettings(workspaceId, provider, {
        profile: {
          name: botName.trim(),
          shortDescription: shortDescription.trim(),
          description: description.trim(),
          photoUrl: photoUrl.trim(),
        },
        locales,
        commands,
        commandLocales,
        menu: menuSettings,
        handlingMode,
      }),
    onSuccess: (data) => {
      // The server may downgrade ai_first when the entitlement is gone —
      // reflect the effective mode instead of the requested one.
      const effective = data?.settings?.handlingMode;
      if (effective === 'human_only' || effective === 'ai_first') setHandlingMode(effective);
      toast({ title: t('plugins.telegram.settingsSaved', { provider: providerLabel }) });
      refresh();
    },
    onError: (err: BotError) =>
      toast({ variant: 'destructive', title: t('plugins.error.generic'), description: err?.message }),
  });

  const onProfileApplied = () => {
    toast({ title: t('plugins.telegram.brandingApplied') });
    refresh();
  };
  const onProfileFailed = (err: BotError) =>
    toast({ variant: 'destructive', title: t('plugins.telegram.brandingFailed'), description: err?.message });
  // The command menu goes with it on the server, from the saved settings.
  const applyProfile = useMutation({
    mutationFn: () =>
      pluginsApi.telegramProfile(workspaceId, {
        name: botName.trim() || undefined,
        short_description: shortDescription.trim() || undefined,
        description: description.trim() || undefined,
      }, provider),
    onSuccess: (answer) => {
      if (!waitFor('profile', answer)) onProfileApplied();
    },
    onError: onProfileFailed,
  });

  // The settings forms save everything they hold, so they open on what was read.
  if (!status) return <ReadPending query={statusRead} skeleton={<Skeleton className="h-64 rounded-xl" />} />;

  const connected = integration?.status === 'connected';
  const hasToken = !!status?.hasToken;

  // Meta signs its webhooks with it (server/services/channels/metaSignature.ts).
  const appSecretField = (
    <div className="space-y-1.5">
      <Label htmlFor="meta-app-secret">{t('plugins.whatsapp.appSecret')}</Label>
      <Input
        id="meta-app-secret"
        dir="ltr"
        type="password"
        autoComplete="off"
        maxLength={256}
        value={appSecret}
        onChange={(e) => setAppSecret(e.target.value)}
      />
      <p className="text-xs text-muted-foreground">{t('plugins.whatsapp.appSecretHint')}</p>
    </div>
  );

  if (section === 'connection') {
    return (
      <div className="space-y-4">
        <Card className="space-y-4 p-4">
          {integration?.botUsername && (
            <div className="flex flex-wrap items-center gap-2 text-sm">
              {connected ? (
                <CheckCircle2 className="h-4 w-4 text-emerald-500" />
              ) : (
                <AlertCircle className="h-4 w-4 text-amber-500" />
              )}
              <span className="text-muted-foreground">{t('plugins.telegram.connectedAs')}</span>
              <Badge variant="secondary" dir="ltr">@{integration.botUsername}</Badge>
              <Badge variant={connected ? 'default' : 'outline'}>{integration.status}</Badge>
            </div>
          )}

          {isX ? (
            <div className="space-y-3">
              <div className="space-y-1.5">
                <Label htmlFor="x-api-key">{t('plugins.x.apiKey')}</Label>
                <Input
                  id="x-api-key"
                  dir="ltr"
                  autoComplete="off"
                  value={xApiKey}
                  onChange={(e) => setXApiKey(e.target.value)}
                />
                <p className="text-xs text-muted-foreground">{t('plugins.x.apiKeyHint')}</p>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="x-api-secret">{t('plugins.x.apiSecret')}</Label>
                <Input
                  id="x-api-secret"
                  dir="ltr"
                  type="password"
                  autoComplete="off"
                  value={xApiSecret}
                  onChange={(e) => setXApiSecret(e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="x-access-token">{t('plugins.x.accessToken')}</Label>
                <Input
                  id="x-access-token"
                  dir="ltr"
                  type="password"
                  autoComplete="off"
                  value={token}
                  onChange={(e) => setToken(e.target.value)}
                />
                <p className="text-xs text-muted-foreground">{t('plugins.x.accessTokenHint')}</p>
                {hasToken && !token && (
                  <p className="text-xs text-emerald-600">{t('plugins.telegram.tokenStored')}</p>
                )}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="x-access-token-secret">{t('plugins.x.accessTokenSecret')}</Label>
                <Input
                  id="x-access-token-secret"
                  dir="ltr"
                  type="password"
                  autoComplete="off"
                  value={xAccessTokenSecret}
                  onChange={(e) => setXAccessTokenSecret(e.target.value)}
                />
              </div>
            </div>
          ) : isInstagram ? (
            <div className="space-y-3">
              <div className="space-y-1.5">
                <Label htmlFor="ig-account-id">{t('plugins.instagram.accountId')}</Label>
                <Input
                  id="ig-account-id"
                  dir="ltr"
                  autoComplete="off"
                  placeholder="17841400000000000"
                  value={igAccountId}
                  onChange={(e) => setIgAccountId(e.target.value)}
                />
                <p className="text-xs text-muted-foreground">{t('plugins.instagram.accountIdHint')}</p>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="ig-token">{t('plugins.instagram.accessToken')}</Label>
                <Input
                  id="ig-token"
                  dir="ltr"
                  type="password"
                  autoComplete="off"
                  placeholder="EAAG..."
                  value={token}
                  onChange={(e) => setToken(e.target.value)}
                />
                <p className="text-xs text-muted-foreground">{t('plugins.instagram.accessTokenHint')}</p>
                {hasToken && !token && (
                  <p className="text-xs text-emerald-600">{t('plugins.telegram.tokenStored')}</p>
                )}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="ig-page-id">{t('plugins.instagram.pageId')}</Label>
                <Input
                  id="ig-page-id"
                  dir="ltr"
                  autoComplete="off"
                  placeholder={`(${t('adminProviders.form.optional')})`}
                  value={igPageId}
                  onChange={(e) => setIgPageId(e.target.value)}
                />
                <p className="text-xs text-muted-foreground">{t('plugins.instagram.pageIdHint')}</p>
              </div>
              {appSecretField}
            </div>
          ) : isCloudApi ? (
            <div className="space-y-3">
              <div className="space-y-1.5">
                <Label htmlFor="wa-phone-id">{t('plugins.whatsapp.phoneNumberId')}</Label>
                <Input
                  id="wa-phone-id"
                  dir="ltr"
                  autoComplete="off"
                  placeholder="123456789012345"
                  value={phoneNumberId}
                  onChange={(e) => setPhoneNumberId(e.target.value)}
                />
                <p className="text-xs text-muted-foreground">{t('plugins.whatsapp.phoneNumberIdHint')}</p>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="wa-token">{t('plugins.whatsapp.accessToken')}</Label>
                <Input
                  id="wa-token"
                  dir="ltr"
                  type="password"
                  autoComplete="off"
                  placeholder="EAAG..."
                  value={token}
                  onChange={(e) => setToken(e.target.value)}
                />
                <p className="text-xs text-muted-foreground">{t('plugins.whatsapp.accessTokenHint')}</p>
                {hasToken && !token && (
                  <p className="text-xs text-emerald-600">{t('plugins.telegram.tokenStored')}</p>
                )}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="wa-waba">{t('plugins.whatsapp.businessAccountId')}</Label>
                <Input
                  id="wa-waba"
                  dir="ltr"
                  autoComplete="off"
                  placeholder={`(${t('adminProviders.form.optional')})`}
                  value={businessAccountId}
                  onChange={(e) => setBusinessAccountId(e.target.value)}
                />
              </div>
              {appSecretField}
            </div>
          ) : (
            <div className="space-y-1.5">
              <Label htmlFor="telegram-token">{t('plugins.telegram.botToken')}</Label>
              <Input
                id="telegram-token"
                dir="ltr"
                autoComplete="off"
                placeholder="123456789:AA..."
                value={token}
                onChange={(e) => setToken(e.target.value)}
              />
              <p className="text-xs text-muted-foreground">{t('plugins.telegram.botTokenHint')}</p>
              {hasToken && !token && (
                <p className="text-xs text-emerald-600">{t('plugins.telegram.tokenStored')}</p>
              )}
            </div>
          )}

          {/* Callback URL + verify token belong to the provider dashboard for
              Cloud API providers, so they are displayed, not registered. */}
          {!managesWebhook && integration?.webhookUrl && (
            <div className="space-y-2 rounded-xl border border-primary/20 bg-primary/5 p-3">
              <p className="text-sm font-medium">
                {isInstagram ? t('plugins.instagram.webhookSetupTitle') : t('plugins.whatsapp.webhookSetupTitle')}
              </p>
              <p className="text-xs text-muted-foreground">
                {isInstagram ? t('plugins.instagram.webhookSetupHint') : t('plugins.whatsapp.webhookSetupHint')}
              </p>
              <div className="space-y-1.5">
                <Label className="text-xs">{t('plugins.whatsapp.callbackUrl')}</Label>
                <Input dir="ltr" readOnly value={integration.webhookUrl} onFocus={(e) => e.currentTarget.select()} />
              </div>
              {integration.verifyToken && (
                <div className="space-y-1.5">
                  <Label className="text-xs">{t('plugins.whatsapp.verifyToken')}</Label>
                  <Input
                    dir="ltr"
                    readOnly
                    value={integration.verifyToken}
                    onFocus={(e) => e.currentTarget.select()}
                  />
                </div>
              )}
            </div>
          )}




          {integration && (
            <div className="grid grid-cols-2 gap-3 rounded-lg border p-3 text-xs">
              {([
                ['plugins.telegram.webhookRegistered', integration.webhookRegisteredAt],
                ['plugins.telegram.webhookVerified', integration.webhookVerifiedAt],
                ['plugins.telegram.lastInbound', integration.lastInboundAt],
                ['plugins.telegram.lastOutbound', integration.lastOutboundAt],
              ] as const).map(([key, value]) => (
                <div key={key}>
                  <p className="text-muted-foreground">{t(key as never)}</p>
                  <p>{value ? formatDateTime(value) : t('plugins.telegram.never')}</p>
                </div>
              ))}
              {integration.lastErrorCode && (
                <div className="col-span-2 flex items-start gap-1.5 text-destructive">
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span className="break-all" dir="ltr">
                    {integration.lastErrorCode}
                    {integration.lastErrorAt ? ` · ${formatDateTime(integration.lastErrorAt)}` : ''}
                  </span>
                </div>
              )}
            </div>
          )}

          {diagnostics && (
            <div className="space-y-1.5">
              <Label>{t('plugins.telegram.diagnosticsTitle')}</Label>
              <pre dir="ltr" className="max-h-56 overflow-auto rounded-lg bg-muted p-3 text-[11px]">
                {JSON.stringify(diagnostics, null, 2)}
              </pre>
            </div>
          )}

          <Separator />

          {waitingNote}
          <div className="flex flex-wrap items-center justify-end gap-2">
            {status?.installed && (
              <Button
                type="button"
                variant="outline"
                disabled={runDiagnostics.isPending || !hasToken}
                onClick={() => runDiagnostics.mutate()}
              >
                {runDiagnostics.isPending ? (
                  <Loader2 className="me-2 h-4 w-4 animate-spin" />
                ) : (
                  <Stethoscope className="me-2 h-4 w-4" />
                )}
                {t('plugins.action.runDiagnostics')}
              </Button>
            )}

            {hasToken && managesWebhook && (
              <Button type="button" variant="outline" disabled={reconnect.isPending || !!waiting} onClick={() => reconnect.mutate()}>
                {reconnect.isPending ? (
                  <Loader2 className="me-2 h-4 w-4 animate-spin" />
                ) : (
                  <RefreshCw className="me-2 h-4 w-4" />
                )}
                {t('plugins.action.repairWebhook')}
              </Button>
            )}

            {hasToken && (
              <Button
                type="button"
                variant="ghost"
                className="text-destructive"
                disabled={disconnect.isPending}
                onClick={() => {
                  if (window.confirm(t('plugins.telegram.confirmDisconnect', { provider: providerLabel }))) disconnect.mutate();
                }}
              >
                {disconnect.isPending && <Loader2 className="me-2 h-4 w-4 animate-spin" />}
                {t('plugins.action.disconnect')}
              </Button>
            )}

            <Button
              type="button"
              disabled={
                connect.isPending ||
                !!waiting ||
                token.trim().length < 20 ||
                (isCloudApi && phoneNumberId.trim().length < 5) ||
                (isInstagram && igAccountId.trim().length < 5)
              }
              onClick={() => connect.mutate()}
            >
              {connect.isPending ? (
                <Loader2 className="me-2 h-4 w-4 animate-spin" />
              ) : (
                <PlugZap className="me-2 h-4 w-4" />
              )}
              {hasToken ? t('plugins.action.replaceToken') : t('plugins.action.connect')}
            </Button>
          </div>
        </Card>
      </div>
    );
  }

  if (!hasToken) {
    return (
      <Card className="p-10 text-center text-sm text-muted-foreground">
        {t('plugins.telegram.connectFirst')}
      </Card>
    );
  }

  if (section === 'menu') {
    return (
      <div className="space-y-4">
        <Card className="space-y-4 p-4">
          <div>
            <Label>{t('plugins.telegram.menuTitle')}</Label>
            <p className="text-xs text-muted-foreground">{t('plugins.telegram.menuHint')}</p>
          </div>

          {([
            ['guidesEnabled', BookOpen, 'plugins.telegram.menuGuides', 'plugins.telegram.menuGuidesHint'],
            ['faqEnabled', HelpCircle, 'plugins.telegram.menuFaq', 'plugins.telegram.menuFaqHint'],
            ['offlineNoticeEnabled', MoonStar, 'plugins.telegram.offlineNotice', 'plugins.telegram.offlineNoticeHint'],
            ['lockWhenOffline', Lock, 'plugins.telegram.offlineLock', 'plugins.telegram.offlineLockHint'],
          ] as const).map(([key, Icon, labelKey, hintKey]) => (
            <div key={key} className="flex items-start justify-between gap-4 rounded-xl border p-3">
              <div className="flex items-start gap-3">
                <span className="rounded-lg bg-primary/10 p-2 text-primary">
                  <Icon className="h-4 w-4" />
                </span>
                <div>
                  <p className="text-sm font-medium">{t(labelKey as never)}</p>
                  <p className="text-xs text-muted-foreground">{t(hintKey as never, { provider: providerLabel })}</p>
                </div>
              </div>
              <Switch
                checked={menuSettings[key]}
                onCheckedChange={(value) => setMenuSettings((prev) => ({ ...prev, [key]: value }))}
              />
            </div>
          ))}
        </Card>

        {menuSettings.faqEnabled && (
          <Card className="space-y-2 p-4">
            <div className="flex items-start gap-3">
              <span className="rounded-lg bg-primary/10 p-2 text-primary">
                <HelpCircle className="h-4 w-4" />
              </span>
              <div className="space-y-1">
                <p className="text-sm font-medium">{t('plugins.telegram.faqTitle')}</p>
                <p className="text-xs text-muted-foreground">{t('plugins.telegram.faqSourceHint')}</p>
                <Button asChild variant="outline" size="sm" className="mt-1">
                  <Link to={`${wsPath('/knowledge-base')}?tab=qna`}>{t('plugins.telegram.faqManage')}</Link>
                </Button>
              </div>
            </div>
          </Card>
        )}

        <div className="flex justify-end">
          <Button type="button" disabled={saveSettings.isPending} onClick={() => saveSettings.mutate()}>
            {saveSettings.isPending && <Loader2 className="me-2 h-4 w-4 animate-spin" />}
            {t('plugins.telegram.saveSettings')}
          </Button>
        </div>
      </div>
    );
  }

  if (section === 'branding') {
    return (
      <Card className="space-y-4 p-4">
        {!supportsBotProfile && (
          <p className="rounded-xl border border-amber-500/40 bg-amber-500/5 p-3 text-xs text-muted-foreground">
            {t('plugins.telegram.brandingUnsupported', { provider: providerLabel })}
          </p>
        )}
        <div className="space-y-1.5">
          <Label htmlFor="telegram-bot-name">{t('plugins.telegram.brandingName')}</Label>
          <Input id="telegram-bot-name" value={botName} maxLength={64} onChange={(e) => setBotName(e.target.value)} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="telegram-bot-short">{t('plugins.telegram.brandingShort')}</Label>
          <Input
            id="telegram-bot-short"
            value={shortDescription}
            maxLength={120}
            onChange={(e) => setShortDescription(e.target.value)}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="telegram-bot-desc">{t('plugins.telegram.brandingDescription')}</Label>
          <Textarea
            id="telegram-bot-desc"
            rows={3}
            value={description}
            maxLength={512}
            onChange={(e) => setDescription(e.target.value)}
          />
        </div>
        <div className="space-y-2">
          <Label>{t('plugins.telegram.photoUrl')}</Label>
          <div className="flex items-center gap-3">
            <Avatar className="h-16 w-16 border">
              {photoUrl ? <AvatarImage src={photoUrl} alt={botName || 'bot'} /> : null}
              <AvatarFallback><Bot className="h-6 w-6 text-muted-foreground" /></AvatarFallback>
            </Avatar>
            <div className="flex flex-wrap gap-2">
              <input
                ref={photoInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (file) uploadPhoto(file);
                }}
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={photoUploading}
                onClick={() => photoInputRef.current?.click()}
              >
                {photoUploading ? (
                  <><Loader2 className="me-2 h-4 w-4 animate-spin" />{t('plugins.telegram.photoUploading')}</>
                ) : (
                  <><Upload className="me-2 h-4 w-4" />{photoUrl ? t('plugins.telegram.photoReplace') : t('plugins.telegram.photoUpload')}</>
                )}
              </Button>
              {photoUrl && !photoUploading && (
                <Button type="button" variant="ghost" size="sm" onClick={() => setPhotoUrl('')}>
                  <Trash2 className="me-2 h-4 w-4" />
                  {t('plugins.telegram.photoRemove')}
                </Button>
              )}
            </div>
          </div>
          <p className="text-xs text-muted-foreground">{t('plugins.telegram.photoUrlHint', { provider: providerLabel })}</p>
        </div>


        {waitingNote}
        <div className="flex flex-wrap justify-end gap-2">
          {supportsBotProfile && (
            <Button type="button" variant="secondary" disabled={applyProfile.isPending || !!waiting} onClick={() => applyProfile.mutate()}>
              {applyProfile.isPending && <Loader2 className="me-2 h-4 w-4 animate-spin" />}
              {t('plugins.telegram.applyBranding')}
            </Button>
          )}
          <Button type="button" disabled={saveSettings.isPending} onClick={() => saveSettings.mutate()}>
            {saveSettings.isPending && <Loader2 className="me-2 h-4 w-4 animate-spin" />}
            {t('plugins.telegram.saveSettings')}
          </Button>
        </div>
      </Card>
    );
  }

  // Only an explicit `true` counts: while the status is loading — or when the
  // Super Admin master switch is off — the AI choice must not flash into view.
  const aiAvailable = status?.aiAvailable === true;
  const aiAgent = status?.aiAgent ?? null;
  const aiSilent =
    aiAvailable && handlingMode === 'ai_first' && aiAgent
      ? !aiAgent.platformAllowed || !aiAgent.agentEnabled
      : false;


  return (
    <Card className="space-y-4 p-4">
      {/* The AI mode only exists when the workspace plan carries the AI
          assistant — otherwise the choice is hidden, not merely disabled. */}
      {aiAvailable && (
        <>
          <div className="space-y-2">
            <Label>{t('plugins.telegram.handlingMode')}</Label>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                size="sm"
                variant={handlingMode === 'human_only' ? 'default' : 'outline'}
                onClick={() => setHandlingMode('human_only')}
              >
                {t('plugins.telegram.handlingModeHumanOnly')}
              </Button>
              <Button
                type="button"
                size="sm"
                variant={handlingMode === 'ai_first' ? 'default' : 'outline'}
                onClick={() => setHandlingMode('ai_first')}
              >
                {t('plugins.telegram.handlingModeAiFirst')}
              </Button>
            </div>
            {aiSilent && (
              <p className="flex items-start gap-1.5 text-xs text-amber-600">
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                {t('plugins.telegram.aiAgentInactive')}
              </p>
            )}
          </div>

          <Separator />
        </>
      )}

      {editableLocales.length > 1 ? (
        <div className="flex flex-wrap gap-2">
          {editableLocales.map((l) => (
            <Button key={l} type="button" size="sm" variant={locale === l ? 'default' : 'outline'} onClick={() => setLocale(l)}>
              {t(`plugins.telegram.locale.${l}` as never)}
            </Button>
          ))}
        </div>
      ) : null}

      <div className="space-y-3" dir={locale === 'fa' ? 'rtl' : 'ltr'}>
        <Label className="text-sm font-semibold">{t('plugins.telegram.messagesRepliesTitle')}</Label>
        {REPLY_KEYS.map((key) => (
          <div key={key} className="space-y-1">
            <Label>{t(`plugins.telegram.message.${key}` as never)}</Label>
            <Textarea
              rows={2}
              value={locales[locale][key] ?? ''}
              onChange={(e) =>
                setLocales((prev) => ({ ...prev, [locale]: { ...prev[locale], [key]: e.target.value } }))
              }
            />
          </div>
        ))}
      </div>

      <Separator />

      <div className="space-y-3" dir={locale === 'fa' ? 'rtl' : 'ltr'}>
        <div>
          <Label className="text-sm font-semibold">{t('plugins.telegram.messagesChromeTitle')}</Label>
          <p className="text-xs text-muted-foreground">{t('plugins.telegram.messagesChromeHint')}</p>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          {CHROME_KEYS.map((key) => (
            <div key={key} className="space-y-1">
              <Label className="text-xs">{t(`plugins.telegram.message.${key}` as never)}</Label>
              <Input
                value={locales[locale][key] ?? ''}
                onChange={(e) =>
                  setLocales((prev) => ({ ...prev, [locale]: { ...prev[locale], [key]: e.target.value } }))
                }
              />
            </div>
          ))}
        </div>
      </div>

      <Separator />

      <div className="space-y-2" dir={locale === 'fa' ? 'rtl' : 'ltr'}>
        <Label>{t('plugins.telegram.commandsTitle')}</Label>
        <p className="text-xs text-muted-foreground">{t('plugins.telegram.commandsHint', { provider: providerLabel })}</p>
        {COMMAND_KEYS.filter(
          (key) =>
            (key !== 'faq' || menuSettings.faqEnabled) && (key !== 'guides' || menuSettings.guidesEnabled),
        ).map((key) => (
          <div key={key} className="flex items-center gap-2">
            <Badge variant="outline" dir="ltr">/{key}</Badge>
            <Input
              value={commandLocales[locale][key]}
              onChange={(e) =>
                setCommandLocales((prev) => ({ ...prev, [locale]: { ...prev[locale], [key]: e.target.value } }))
              }
            />
          </div>
        ))}
      </div>


      <div className="flex justify-end">
        <Button type="button" disabled={saveSettings.isPending} onClick={() => saveSettings.mutate()}>
          {saveSettings.isPending && <Loader2 className="me-2 h-4 w-4 animate-spin" />}
          {t('plugins.telegram.saveSettings')}
        </Button>
      </div>
    </Card>
  );
}

export default TelegramConfigPanel;
