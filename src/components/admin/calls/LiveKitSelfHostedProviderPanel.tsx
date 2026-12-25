/**
 * Self-hosted LiveKit provider admin panel.
 *
 * Mirrors the UX rules of the Agora panel but for a self-hosted server:
 *   - Disabled by default; explicit `enabled` toggle.
 *   - Secrets are write-only — UI shows presence badges, never values.
 *     Send "" to clear, send a value to set, omit to preserve.
 *   - Readiness summary mirrors backend `livekitProvider.isReady()`:
 *     enabled && api_key && api_secret && rtc_url.
 *   - TURN / ICE policy are NOT duplicated here — they live in the generic
 *     RTC / Network section. We only show a short pointer note.
 *
 * Uses the existing endpoints:
 *   GET  /api/admin/calls/livekit
 *   PUT  /api/admin/calls/livekit
 */
import { useEffect, useState } from 'react';
import { Card, CardContent } from '@/components/ui/card';
import { AdminPanel } from '@/components/admin/AdminUi';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Badge } from '@/components/ui/badge';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Separator } from '@/components/ui/separator';
import { useToast } from '@/hooks/use-toast';
import { useTranslation, type TranslationKey } from '@/i18n';
import {
  fetchLiveKitConfig,
  updateLiveKitConfig,
  testLiveKitConnection,
  type LiveKitConfigPublicView,
  type LiveKitConfigPatch,
  type LiveKitTestResult,
} from '@/lib/admin-calls-api';
import { keepTypedFields } from './typedFields';
import { Server, Loader2, Save, ShieldCheck, Info, CheckCircle2, AlertTriangle, Plug } from 'lucide-react';

function ReadinessBadge({ ok, label }: { ok: boolean; label: string }) {
  return (
    <Badge variant={ok ? 'default' : 'secondary'} className="gap-1 text-[10px]">
      {ok ? <CheckCircle2 className="h-3 w-3" /> : <AlertTriangle className="h-3 w-3" />}
      {label}
    </Badge>
  );
}

/** The text fields that save when they lose focus. */
const TYPED_FIELDS = ['rtc_url', 'ws_url', 'region', 'turn_domain', 'egress_url'] as const;
const TYPED_STORAGE_FIELDS = ['bucket', 'region', 'endpoint'] as const;

export function LiveKitSelfHostedProviderPanel() {
  const { toast } = useToast();
  const { t } = useTranslation();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [cfg, setCfg] = useState<LiveKitConfigPublicView | null>(null);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<LiveKitTestResult | null>(null);
  /**
   * The last config the server confirmed it persisted.
   *
   * Every blur-to-save compares against THIS, never against `cfg`. `cfg`
   * already holds the keystroke that just happened — `onChange` put it
   * there — so a guard of the form `if (typed !== cfg.field)` is false on
   * every blur and the field silently never saves. That was true of all
   * eight fields on this card; the auto-flush in `runTest` below was
   * written to paper over it for the Test button rather than fix it.
   */
  const [saved, setSaved] = useState<LiveKitConfigPublicView | null>(null);

  // Local-only secret edit buffers — never seeded from the server.
  const [apiKeyEdit, setApiKeyEdit] = useState('');
  const [apiSecretEdit, setApiSecretEdit] = useState('');
  const [webhookSecretEdit, setWebhookSecretEdit] = useState('');
  const [s3AccessEdit, setS3AccessEdit] = useState('');
  const [s3SecretEdit, setS3SecretEdit] = useState('');

  async function load() {
    setLoading(true);
    try {
      const r = await fetchLiveKitConfig();
      setCfg(r.livekit);
      setSaved(r.livekit);
    } catch (e: unknown) {
      toast({
        title: t('admin.voiceVideo.livekit.loadFailed' as TranslationKey),
        description: e instanceof Error ? e.message : String(e),
        variant: 'destructive',
      });
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
    // Mount-only: load() reads t/toast, and a language switch must not refetch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Whether it was saved. */
  async function save(patch: LiveKitConfigPatch): Promise<boolean> {
    setSaving(true);
    try {
      const r = await updateLiveKitConfig(patch);
      setCfg((cur) =>
        cur && {
          ...keepTypedFields(r.livekit, cur, saved, patch, TYPED_FIELDS),
          recording_storage: keepTypedFields(
            r.livekit.recording_storage, cur.recording_storage, saved?.recording_storage, patch.recording_storage, TYPED_STORAGE_FIELDS,
          ),
        },
      );
      setSaved(r.livekit);
      if ('api_key' in patch) setApiKeyEdit('');
      if ('api_secret' in patch) setApiSecretEdit('');
      if ('webhook_secret' in patch) setWebhookSecretEdit('');
      if (patch.recording_storage && 'access_key' in patch.recording_storage) setS3AccessEdit('');
      if (patch.recording_storage && 'secret_key' in patch.recording_storage) setS3SecretEdit('');
      // Stale once config changes — force a fresh probe.
      setTestResult(null);
      toast({ title: t('admin.voiceVideo.livekit.saved' as TranslationKey) });
      return true;
    } catch (e: unknown) {
      setCfg((cur) =>
        cur && saved && {
          ...keepTypedFields(saved, cur, saved, patch, TYPED_FIELDS),
          recording_storage: keepTypedFields(
            saved.recording_storage, cur.recording_storage, saved.recording_storage, patch.recording_storage, TYPED_STORAGE_FIELDS,
          ),
        },
      );
      toast({ title: t('admin.voiceVideo.livekit.saveFailed' as TranslationKey), description: e instanceof Error ? e.message : String(e), variant: 'destructive' });
      return false;
    } finally {
      setSaving(false);
    }
  }

  async function runTest() {
    if (!cfg) return;
    // Auto-flush any unsaved URL/region edits the user typed but didn't blur
    // before clicking Test. Without this, Test races against state and the
    // server returns "RTC URL is required before testing."
    const pendingPatch: LiveKitConfigPatch = {};
    const currentRtc = (cfg.rtc_url ?? '').trim();
    const currentWs = (cfg.ws_url ?? '').trim();
    const currentRegion = (cfg.region ?? '').trim();
    const currentEgress = (cfg.egress_url ?? '').trim();
    if (currentRtc !== (saved?.rtc_url ?? '')) pendingPatch.rtc_url = currentRtc || null;
    if (currentWs !== (saved?.ws_url ?? '')) pendingPatch.ws_url = currentWs || null;
    if (currentRegion !== (saved?.region ?? '')) pendingPatch.region = currentRegion || null;
    if (cfg.egress_enabled && currentEgress !== (saved?.egress_url ?? '')) {
      pendingPatch.egress_url = currentEgress || null;
    }
    if (Object.keys(pendingPatch).length > 0) {
      // save() already toasted; abort the test so we don't probe with stale data.
      if (!(await save(pendingPatch))) return;
    }
    if (!currentRtc) {
      toast({
        title: t('admin.voiceVideo.livekit.rtcRequired' as TranslationKey),
        description: t('admin.voiceVideo.livekit.rtcRequiredHint' as TranslationKey),
        variant: 'destructive',
      });
      return;
    }
    setTesting(true);
    setTestResult(null);
    try {
      const r = await testLiveKitConnection();
      setTestResult(r);
      toast({
        title: r.ok ? t('admin.voiceVideo.livekit.testOk' as TranslationKey) : t('admin.voiceVideo.livekit.testFailed' as TranslationKey),
        description: r.ok
          ? t('admin.voiceVideo.livekit.reached' as TranslationKey, { url: r.rtc_url, latency: r.latency_ms })
          : r.error || t('admin.voiceVideo.livekit.unknownError' as TranslationKey),
        variant: r.ok ? 'default' : 'destructive',
      });
    } catch (e: unknown) {
      setTestResult({ ok: false, error: e instanceof Error ? e.message : String(e) });
      toast({ title: t('admin.voiceVideo.livekit.testFailed' as TranslationKey), description: e instanceof Error ? e.message : String(e), variant: 'destructive' });
    } finally {
      setTesting(false);
    }
  }

  if (loading || !cfg) {
    return (
      <Card>
        <CardContent className="flex items-center justify-center py-12">
          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
        </CardContent>
      </Card>
    );
  }

  // Mirror of livekitProvider.isReady() in the backend.
  const ready = cfg.enabled && cfg.api_key_present && cfg.api_secret_present && !!cfg.rtc_url;
  // What a recording needs to be written anywhere (livekitProvider.startRecording).
  const store = saved?.recording_storage;
  const hasStore = !!store?.bucket && store.access_key_present && store.secret_key_present;
  // For the Test button: trust the *typed* RTC URL too (we'll auto-save before probing).
  const canTest = cfg.enabled && cfg.api_key_present && cfg.api_secret_present && !!(cfg.rtc_url ?? '').trim();

  return (
    <AdminPanel
      icon={Server}
      tone={ready ? 'success' : 'warning'}
      title={
        <span className="flex flex-wrap items-center gap-2">
          LiveKit
              <Badge variant="outline" className="gap-1 font-normal">
                <ShieldCheck className="h-3 w-3" /> {t('admin.voiceVideo.livekit.selfHosted' as TranslationKey)}
              </Badge>
              <Badge variant={ready ? 'default' : 'secondary'} className="gap-1 font-normal">
                {ready ? <CheckCircle2 className="h-3 w-3" /> : <AlertTriangle className="h-3 w-3" />}
                {ready ? t('admin.voiceVideo.livekit.ready' as TranslationKey) : t('admin.voiceVideo.livekit.notReady' as TranslationKey)}
              </Badge>
        </span>
      }
      description={t('admin.voiceVideo.livekit.description' as TranslationKey)}
      action={
          <div className="flex items-center gap-2 rounded-lg border bg-muted/30 px-3 py-1.5">
            <Label htmlFor="livekit-enabled" className="text-sm">
              {t('admin.voiceVideo.livekit.enabled' as TranslationKey)}
            </Label>
            <Switch
              id="livekit-enabled"
              checked={cfg.enabled}
              onCheckedChange={(v) => save({ enabled: v })}
              disabled={saving}
            />
          </div>
      }
    >
      <div className="space-y-4">
        {/* Readiness summary — mirrors backend livekitProvider.isReady() */}
        <div className="rounded-md border border-border p-3 space-y-2 bg-muted/20">
          <div className="flex items-center justify-between">
            <div className="text-xs font-semibold text-foreground">
              {t('admin.voiceVideo.livekit.readiness' as TranslationKey)}
            </div>
            <Button
              size="sm"
              variant="outline"
              onClick={runTest}
              disabled={testing || saving || !canTest}
              title={
                !canTest
                  ? t('admin.voiceVideo.livekit.testDisabledHint' as TranslationKey)
                  : t('admin.voiceVideo.livekit.testHint' as TranslationKey)
              }
            >
              {testing ? (
                <Loader2 className="h-3.5 w-3.5 me-1.5 animate-spin" />
              ) : (
                <Plug className="h-3.5 w-3.5 me-1.5" />
              )}
              {t('admin.voiceVideo.livekit.testConnection' as TranslationKey)}
            </Button>
          </div>
          <div className="flex flex-wrap gap-2">
            <ReadinessBadge ok={cfg.enabled} label={t('admin.voiceVideo.livekit.enabled' as TranslationKey)} />
            <ReadinessBadge ok={cfg.api_key_present} label={t('admin.voiceVideo.livekit.apiKey' as TranslationKey)} />
            <ReadinessBadge ok={cfg.api_secret_present} label={t('admin.voiceVideo.livekit.apiSecret' as TranslationKey)} />
            <ReadinessBadge ok={!!cfg.rtc_url} label={t('admin.voiceVideo.livekit.rtcUrl' as TranslationKey)} />
          </div>
          {!ready && (
            <p className="text-[11px] text-muted-foreground">{t('admin.voiceVideo.livekit.readinessHint' as TranslationKey)}</p>
          )}
          {testResult && (
            <div
              className={
                'mt-2 rounded-md border p-2 text-xs ' +
                (testResult.ok
                  ? 'border-primary/40 bg-primary/5 text-foreground'
                  : 'border-destructive/40 bg-destructive/5 text-destructive')
              }
            >
              {testResult.ok ? (
                <div className="flex items-center gap-1.5">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  <span>
                    {t('admin.voiceVideo.livekit.reached' as TranslationKey, {
                      url: testResult.rtc_url,
                      latency: testResult.latency_ms,
                    })}
                  </span>
                </div>
              ) : (
                <div className="flex items-start gap-1.5">
                  <AlertTriangle className="h-3.5 w-3.5 mt-0.5 shrink-0" />
                  <span className="break-words">{testResult.error}</span>
                </div>
              )}
            </div>
          )}
        </div>

        {/* URLs */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <Label>{t('admin.voiceVideo.livekit.rtcUrl' as TranslationKey)}</Label>
            <Input
              value={cfg.rtc_url ?? ''}
              onChange={(e) => setCfg({ ...cfg, rtc_url: e.target.value })}
              onBlur={(e) => {
                const v = e.target.value.trim();
                if (v !== (saved?.rtc_url ?? '')) save({ rtc_url: v || null });
              }}
              placeholder="wss://livekit.example.com"
            />
            <p className="text-[11px] text-muted-foreground mt-1">{t('admin.voiceVideo.livekit.rtcHint' as TranslationKey)}</p>
          </div>
          <div>
            <Label>{t('admin.voiceVideo.livekit.websocketUrl' as TranslationKey)}</Label>
            <Input
              value={cfg.ws_url ?? ''}
              onChange={(e) => setCfg({ ...cfg, ws_url: e.target.value })}
              onBlur={(e) => {
                const v = e.target.value.trim();
                if (v !== (saved?.ws_url ?? '')) save({ ws_url: v || null });
              }}
              placeholder="wss://livekit.example.com"
            />
            <p className="text-[11px] text-muted-foreground mt-1">
              {t('admin.voiceVideo.livekit.websocketHint' as TranslationKey)}
            </p>
          </div>
          <div>
            <Label>{t('admin.voiceVideo.livekit.region' as TranslationKey)}</Label>
            <Input
              value={cfg.region ?? ''}
              onChange={(e) => setCfg({ ...cfg, region: e.target.value })}
              onBlur={(e) => {
                const v = e.target.value.trim();
                if (v !== (saved?.region ?? '')) save({ region: v || null });
              }}
              placeholder="e.g. eu-west, us-east"
            />
          </div>
          <div>
            <Label>{t('admin.voiceVideo.livekit.turnDomain' as TranslationKey)}</Label>
            <Input
              value={cfg.turn_domain ?? ''}
              onChange={(e) => setCfg({ ...cfg, turn_domain: e.target.value })}
              onBlur={(e) => {
                const v = e.target.value.trim();
                if (v !== (saved?.turn_domain ?? '')) save({ turn_domain: v || null });
              }}
              placeholder="e.g. turn.example.com"
            />
            <p className="text-[11px] text-muted-foreground mt-1">
              {t('admin.voiceVideo.livekit.turnDomainHint' as TranslationKey)}
            </p>
          </div>
        </div>

        <Separator />

        {/* Credentials (write-only) */}
        <div className="space-y-3">
          <div>
            <div className="flex items-center justify-between">
              <Label>{t('admin.voiceVideo.livekit.apiKey' as TranslationKey)}</Label>
              <Badge variant={cfg.api_key_present ? 'default' : 'secondary'}>
                {cfg.api_key_present
                  ? t('admin.voiceVideo.livekit.configured' as TranslationKey)
                  : t('admin.voiceVideo.livekit.notSet' as TranslationKey)}
              </Badge>
            </div>
            <div className="flex gap-2 mt-1">
              <Input
                type="password"
                value={apiKeyEdit}
                onChange={(e) => setApiKeyEdit(e.target.value)}
                placeholder={
                  cfg.api_key_present
                    ? t('admin.voiceVideo.livekit.keepCurrent' as TranslationKey)
                    : t('admin.voiceVideo.livekit.pasteApiKey' as TranslationKey)
                }
              />
              <Button
                variant="outline"
                disabled={saving || apiKeyEdit === ''}
                onClick={() => save({ api_key: apiKeyEdit })}
              >
                <Save className="h-4 w-4 me-2" /> {t('admin.voiceVideo.livekit.save' as TranslationKey)}
              </Button>
              {cfg.api_key_present && (
                <Button variant="ghost" disabled={saving} onClick={() => save({ api_key: '' })}>
                  {t('admin.voiceVideo.livekit.clear' as TranslationKey)}
                </Button>
              )}
            </div>
          </div>

          <div>
            <div className="flex items-center justify-between">
              <Label>{t('admin.voiceVideo.livekit.apiSecret' as TranslationKey)}</Label>
              <Badge variant={cfg.api_secret_present ? 'default' : 'secondary'}>
                {cfg.api_secret_present
                  ? t('admin.voiceVideo.livekit.configured' as TranslationKey)
                  : t('admin.voiceVideo.livekit.notSet' as TranslationKey)}
              </Badge>
            </div>
            <div className="flex gap-2 mt-1">
              <Input
                type="password"
                value={apiSecretEdit}
                onChange={(e) => setApiSecretEdit(e.target.value)}
                placeholder={
                  cfg.api_secret_present
                    ? t('admin.voiceVideo.livekit.keepCurrent' as TranslationKey)
                    : t('admin.voiceVideo.livekit.pasteApiSecret' as TranslationKey)
                }
              />
              <Button
                variant="outline"
                disabled={saving || apiSecretEdit === ''}
                onClick={() => save({ api_secret: apiSecretEdit })}
              >
                <Save className="h-4 w-4 me-2" /> {t('admin.voiceVideo.livekit.save' as TranslationKey)}
              </Button>
              {cfg.api_secret_present && (
                <Button variant="ghost" disabled={saving} onClick={() => save({ api_secret: '' })}>
                  {t('admin.voiceVideo.livekit.clear' as TranslationKey)}
                </Button>
              )}
            </div>
          </div>
        </div>

        <Separator />

        {/* Webhooks */}
        <div>
          <div className="flex items-center justify-between">
            <div>
              <Label>{t('admin.voiceVideo.livekit.webhookSecret' as TranslationKey)}</Label>
              <p className="text-[11px] text-muted-foreground">
                {t('admin.voiceVideo.livekit.webhookSecretHint' as TranslationKey)}
              </p>
            </div>
            <Badge variant={cfg.webhook_secret_present ? 'default' : 'secondary'}>
              {cfg.webhook_secret_present
                ? t('admin.voiceVideo.livekit.configured' as TranslationKey)
                : t('admin.voiceVideo.livekit.notSet' as TranslationKey)}
            </Badge>
          </div>
          <div className="flex gap-2 mt-1">
            <Input
              type="password"
              value={webhookSecretEdit}
              onChange={(e) => setWebhookSecretEdit(e.target.value)}
              placeholder={
                cfg.webhook_secret_present
                  ? t('admin.voiceVideo.livekit.keepCurrent' as TranslationKey)
                  : t('admin.voiceVideo.livekit.webhookSecretPlaceholder' as TranslationKey)
              }
            />
            <Button
              variant="outline"
              disabled={saving || webhookSecretEdit === ''}
              onClick={() => save({ webhook_secret: webhookSecretEdit })}
            >
              <Save className="h-4 w-4 me-2" /> {t('admin.voiceVideo.livekit.save' as TranslationKey)}
            </Button>
            {cfg.webhook_secret_present && (
              <Button variant="ghost" disabled={saving} onClick={() => save({ webhook_secret: '' })}>
                {t('admin.voiceVideo.livekit.clear' as TranslationKey)}
              </Button>
            )}
          </div>
        </div>

        <Separator />

        {/* Egress */}
        <div className="flex items-center justify-between">
          <div>
            <Label>{t('admin.voiceVideo.livekit.egress' as TranslationKey)}</Label>
            <p className="text-[11px] text-muted-foreground">{t('admin.voiceVideo.livekit.egressHint' as TranslationKey)}</p>
          </div>
          <Switch checked={cfg.egress_enabled} onCheckedChange={(v) => save({ egress_enabled: v })} disabled={saving} />
        </div>
        {cfg.egress_enabled && !hasStore && (
          <p role="status" className="flex items-start gap-2 rounded-md border border-warning/40 bg-warning/10 p-2.5 text-xs text-foreground">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" />
            {t('admin.voiceVideo.livekit.egressNoStore' as TranslationKey)}
          </p>
        )}
        {cfg.egress_enabled && (
          <div>
            <Label>{t('admin.voiceVideo.livekit.egressUrl' as TranslationKey)}</Label>
            <Input
              value={cfg.egress_url ?? ''}
              onChange={(e) => setCfg({ ...cfg, egress_url: e.target.value })}
              onBlur={(e) => {
                const v = e.target.value.trim();
                if (v !== (saved?.egress_url ?? '')) save({ egress_url: v || null });
              }}
              placeholder="https://egress.example.com"
            />
          </div>
        )}

        {/* Recording storage */}
        {cfg.egress_enabled && (
          <>
            <Separator />
            <div className="space-y-3">
              <div className="text-xs font-semibold text-foreground">
                {t('admin.voiceVideo.livekit.storageTitle' as TranslationKey)}
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <Label>{t('admin.voiceVideo.livekit.vendor' as TranslationKey)}</Label>
                  <select
                    className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                    value={cfg.recording_storage.vendor ?? ''}
                    onChange={(e) => {
                      const v = e.target.value;
                      const vendor = v === 's3' || v === 's3_compatible' ? v : null;
                      save({ recording_storage: { vendor } });
                    }}
                    disabled={saving}
                  >
                    <option value="">— {t('admin.voiceVideo.livekit.none' as TranslationKey)} —</option>
                    <option value="s3">AWS S3</option>
                    <option value="s3_compatible">{t('admin.voiceVideo.livekit.s3Compatible' as TranslationKey)}</option>
                  </select>
                </div>
                <div>
                  <Label>{t('admin.voiceVideo.livekit.bucket' as TranslationKey)}</Label>
                  <Input
                    value={cfg.recording_storage.bucket ?? ''}
                    onChange={(e) =>
                      setCfg({
                        ...cfg,
                        recording_storage: { ...cfg.recording_storage, bucket: e.target.value },
                      })
                    }
                    onBlur={(e) => {
                      const v = e.target.value.trim();
                      if (v !== (saved?.recording_storage.bucket ?? '')) {
                        save({ recording_storage: { bucket: v || null } });
                      }
                    }}
                    placeholder="bucket-name"
                  />
                </div>
                <div>
                  <Label>{t('admin.voiceVideo.livekit.storageRegion' as TranslationKey)}</Label>
                  <Input
                    value={cfg.recording_storage.region ?? ''}
                    onChange={(e) =>
                      setCfg({
                        ...cfg,
                        recording_storage: { ...cfg.recording_storage, region: e.target.value },
                      })
                    }
                    onBlur={(e) => {
                      const v = e.target.value.trim();
                      if (v !== (saved?.recording_storage.region ?? '')) {
                        save({ recording_storage: { region: v || null } });
                      }
                    }}
                    placeholder="e.g. us-east-1"
                  />
                </div>
                <div>
                  <Label>{t('admin.voiceVideo.livekit.endpoint' as TranslationKey)}</Label>
                  <Input
                    value={cfg.recording_storage.endpoint ?? ''}
                    onChange={(e) =>
                      setCfg({
                        ...cfg,
                        recording_storage: { ...cfg.recording_storage, endpoint: e.target.value },
                      })
                    }
                    onBlur={(e) => {
                      const v = e.target.value.trim();
                      if (v !== (saved?.recording_storage.endpoint ?? '')) {
                        save({ recording_storage: { endpoint: v || null } });
                      }
                    }}
                    placeholder="https://s3.example.com"
                  />
                </div>
              </div>
              <div className="flex items-center justify-between">
                <Label htmlFor="lk-fps" className="text-sm">
                  {t('admin.voiceVideo.livekit.forcePathStyle' as TranslationKey)}
                </Label>
                <Switch
                  id="lk-fps"
                  checked={cfg.recording_storage.force_path_style}
                  onCheckedChange={(v) => save({ recording_storage: { force_path_style: v } })}
                  disabled={saving}
                />
              </div>

              <div>
                <div className="flex items-center justify-between">
                  <Label>{t('admin.voiceVideo.livekit.accessKey' as TranslationKey)}</Label>
                  <Badge variant={cfg.recording_storage.access_key_present ? 'default' : 'secondary'}>
                    {cfg.recording_storage.access_key_present
                      ? t('admin.voiceVideo.livekit.configured' as TranslationKey)
                      : t('admin.voiceVideo.livekit.notSet' as TranslationKey)}
                  </Badge>
                </div>
                <div className="flex gap-2 mt-1">
                  <Input
                    type="password"
                    value={s3AccessEdit}
                    onChange={(e) => setS3AccessEdit(e.target.value)}
                    placeholder={
                      cfg.recording_storage.access_key_present
                        ? t('admin.voiceVideo.livekit.keep' as TranslationKey)
                        : t('admin.voiceVideo.livekit.s3AccessKey' as TranslationKey)
                    }
                  />
                  <Button
                    variant="outline"
                    disabled={saving || s3AccessEdit === ''}
                    onClick={() => save({ recording_storage: { access_key: s3AccessEdit } })}
                  >
                    <Save className="h-4 w-4 me-2" /> {t('admin.voiceVideo.livekit.save' as TranslationKey)}
                  </Button>
                  {cfg.recording_storage.access_key_present && (
                    <Button
                      variant="ghost"
                      disabled={saving}
                      onClick={() => save({ recording_storage: { access_key: '' } })}
                    >
                      {t('admin.voiceVideo.livekit.clear' as TranslationKey)}
                    </Button>
                  )}
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between">
                  <Label>{t('admin.voiceVideo.livekit.secretKey' as TranslationKey)}</Label>
                  <Badge variant={cfg.recording_storage.secret_key_present ? 'default' : 'secondary'}>
                    {cfg.recording_storage.secret_key_present
                      ? t('admin.voiceVideo.livekit.configured' as TranslationKey)
                      : t('admin.voiceVideo.livekit.notSet' as TranslationKey)}
                  </Badge>
                </div>
                <div className="flex gap-2 mt-1">
                  <Input
                    type="password"
                    value={s3SecretEdit}
                    onChange={(e) => setS3SecretEdit(e.target.value)}
                    placeholder={
                      cfg.recording_storage.secret_key_present
                        ? t('admin.voiceVideo.livekit.keep' as TranslationKey)
                        : t('admin.voiceVideo.livekit.s3SecretKey' as TranslationKey)
                    }
                  />
                  <Button
                    variant="outline"
                    disabled={saving || s3SecretEdit === ''}
                    onClick={() => save({ recording_storage: { secret_key: s3SecretEdit } })}
                  >
                    <Save className="h-4 w-4 me-2" /> {t('admin.voiceVideo.livekit.save' as TranslationKey)}
                  </Button>
                  {cfg.recording_storage.secret_key_present && (
                    <Button
                      variant="ghost"
                      disabled={saving}
                      onClick={() => save({ recording_storage: { secret_key: '' } })}
                    >
                      {t('admin.voiceVideo.livekit.clear' as TranslationKey)}
                    </Button>
                  )}
                </div>
              </div>
            </div>
          </>
        )}

        <Separator />

        <Alert>
          <Info className="h-4 w-4" />
          <AlertTitle>{t('admin.voiceVideo.livekit.networkTitle' as TranslationKey)}</AlertTitle>
          <AlertDescription>{t('admin.voiceVideo.livekit.networkHint' as TranslationKey)}</AlertDescription>
        </Alert>
      </div>
    </AdminPanel>
  );
}
