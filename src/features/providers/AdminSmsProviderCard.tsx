/**
 * ADMIN — SMS PROVIDER CARD
 *
 * Dedicated card for the platform SMS provider. Deliberately does NOT use the
 * generic `AdminProviderCard`, because that card reads and writes full provider
 * config straight from the browser. SMS credentials are server-only: this card
 * talks exclusively to `/api/admin/providers/sms`, which returns a redacted
 * view (`hasApiKey`) and never the credential itself.
 */

import { useCallback, useEffect, useState } from 'react';
import { Smartphone, CheckCircle2, XCircle, Loader2, ExternalLink, ShieldCheck, Wallet } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { useToast } from '@/hooks/use-toast';
import { useEdition } from '@/hooks/useEdition';
import { useTranslation } from '@/i18n';
import { formatToman } from '@/lib/money';
import { isRialCurrency, type Edition } from '../../../shared/edition';
import { getSchemaForEdition } from '@/features/providers/schemas';
import {
  adminGetSmsProvider, adminSaveSmsProvider, adminDeleteSmsProvider, adminTestSmsProvider,
  type AdminSmsProviderInfo, type AdminSmsTestResult,
} from '@/lib/api';
import { ConfirmRemoveDialog } from './ConfirmRemoveDialog';
import { SettingsUnread } from './SettingsUnread';
import { refusalText } from '@/lib/refusedFields';
import { readableError } from '@/lib/errorText';

const VERIFY_TEMPLATE_PATTERN = /^[A-Za-z0-9]{1,64}$/;

/**
 * A vendor's account balance as Super Admin reads it. Kavenegar documents its
 * remaincredit in Rial, which the Iranian edition shows in Toman (÷10), never
 * Rial. SMS.ir does not document the unit of its credit (the server reports
 * 'IRR' only by convention, providers/smsir.ts), so it is shown as the plain
 * number, neither converted nor labelled as money. Any other balance is the
 * number with its own code.
 */
function providerBalanceText(
  provider: string | null | undefined,
  balance: number | null | undefined,
  currency: string | null | undefined,
  locale: string,
  edition: Edition,
): string {
  const n = Number(balance);
  if (balance == null || !Number.isFinite(n)) return '—';
  const plain = new Intl.NumberFormat(locale || undefined, { maximumFractionDigits: 2 }).format(n);
  if (provider === 'smsir') return plain;
  const code = (currency || 'IRR').toUpperCase();
  if (edition === 'iran' && provider === 'kavenegar' && isRialCurrency(code)) {
    return formatToman(n, locale, { maximumFractionDigits: 1 });
  }
  return `${plain} ${code}`;
}

const LINE_NUMBER_PATTERN = /^[0-9]{1,20}$/;
const PARAMETER_NAME_PATTERN = /^[A-Za-z0-9_]{1,50}$/;
/**
 * An SMS.ir template writes its placeholder as `#code#`, so that is what an
 * admin copies out of the panel — but the send API wants the bare `code`.
 * Mirrors `normalizeSmsIrParameterName` on the server, which is the
 * authority; this only spares the admin a pointless round trip and a
 * rejection for pasting exactly what the panel showed them.
 */
function normalizeParameterName(raw: string): string {
  return raw.trim().replace(/^#+/, '').replace(/#+$/, '').trim();
}

/** Telnyx Verify Profile ids are UUIDs (mirrors TELNYX_PROFILE_ID_PATTERN on the server). */
const TELNYX_PROFILE_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type RuntimeVendor = 'kavenegar' | 'smsir' | 'telnyx';
const RUNTIME_VENDORS: readonly RuntimeVendor[] = ['kavenegar', 'smsir', 'telnyx'];

/**
 * The SMS panel of Super Admin → Providers. Each edition offers its own
 * runtimes (shared/edition.ts): Kavenegar and SMS.ir in the Iranian edition,
 * Telnyx (Telnyx Verify) in the International edition. Should an edition have
 * none, the panel says plainly that SMS is not available.
 */
export function AdminSmsProviderPanel({ onChanged }: {
  /** A save or a removal was stored: the overview that names who serves reads again. */
  onChanged?: () => void;
} = {}) {
  const { allowsProvider } = useEdition();
  const { t } = useTranslation();
  if (RUNTIME_VENDORS.some((v) => allowsProvider(v))) return <AdminSmsProviderCard onChanged={onChanged} />;
  return (
    <Card data-sms-unavailable>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <Smartphone className="h-4 w-4" />
          {t('adminProviders.smsUnavailable.title')}
        </CardTitle>
      </CardHeader>
      <CardContent>
        <p className="text-sm text-muted-foreground">{t('adminProviders.smsUnavailable.body')}</p>
      </CardContent>
    </Card>
  );
}

export function AdminSmsProviderCard({ onChanged }: { onChanged?: () => void } = {}) {
  const { toast } = useToast();
  const { t, locale } = useTranslation();
  const { edition, allowsProvider } = useEdition();
  // The vendors with a live runtime in this edition, in display order.
  const offered = RUNTIME_VENDORS.filter((v) => allowsProvider(v));
  const [info, setInfo] = useState<AdminSmsProviderInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [removeOpen, setRemoveOpen] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [testResult, setTestResult] = useState<AdminSmsTestResult | null>(null);

  // Form state. `apiKey` always starts empty — the stored secret is never
  // fetched, cached or rendered.
  const [apiKey, setApiKey] = useState('');
  const [verifyTemplate, setVerifyTemplate] = useState('');
  const [sender, setSender] = useState('');
  const [enabled, setEnabled] = useState(true);
  const [vendor, setVendor] = useState<RuntimeVendor>('kavenegar');
  const [lineNumber, setLineNumber] = useState('');
  const [verifyTemplateId, setVerifyTemplateId] = useState('');
  const [verifyParameterName, setVerifyParameterName] = useState('CODE');
  const [verifyProfileId, setVerifyProfileId] = useState('');
  const [channel, setChannel] = useState<'sms' | 'call'>('sms');
  const [voiceFallback, setVoiceFallback] = useState(true);

  // Only this edition's vendors: no Iranian vendor is ever named in International.
  const vendors = getSchemaForEdition('sms', edition)?.vendors ?? [];
  const activeVendorSchema = vendors.find((v) => v.name === vendor);
  const comingSoon = vendors.filter((v) => v.comingSoon);

  const vendorLabel = (name: AdminSmsProviderInfo['providerName']) => {
    if (name === 'disabled' || !allowsProvider(name)) return '—';
    if (name === 'telnyx') return t('adminProviders.smsTelnyx.vendorLabel');
    return vendors.find((v) => v.name === name)?.label ?? name;
  };

  /** Switching vendors always requires a fresh API key — the server enforces this too. */
  const keyKept = info?.hasApiKey === true && info.providerName === vendor;

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setInfo(await adminGetSmsProvider());
    } catch {
      setInfo(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const openDialog = () => {
    setApiKey('');
    const stored = info?.providerName;
    const current: RuntimeVendor =
      stored && stored !== 'disabled' && offered.includes(stored) ? stored : offered[0] ?? 'kavenegar';
    setVendor(current);
    setVerifyProfileId(info?.verifyProfileId ?? '');
    setChannel(info?.channel === 'call' ? 'call' : 'sms');
    setVoiceFallback(info?.voiceFallback !== false);
    setVerifyTemplate(info?.verifyTemplate ?? '');
    setSender(info?.sender ?? '');
    setLineNumber(info?.lineNumber ?? '');
    setVerifyTemplateId(info?.verifyTemplateId != null ? String(info.verifyTemplateId) : '');
    setVerifyParameterName(info?.verifyParameterName ?? 'CODE');
    setEnabled(info?.enabled ?? true);
    setDialogOpen(true);
  };

  const handleSave = async () => {
    if (vendor === 'telnyx') {
      if (!TELNYX_PROFILE_ID_PATTERN.test(verifyProfileId.trim())) {
        toast({
          title: t('adminProviders.smsTelnyx.profileIdInvalid'),
          variant: 'destructive',
        });
        return;
      }
    } else if (vendor === 'kavenegar') {
      if (!VERIFY_TEMPLATE_PATTERN.test(verifyTemplate)) {
        toast({
          title: t('adminProviders.smsErrors.templateInvalid'),
          description: t('adminProviders.smsErrors.templateInvalidHint'),
          variant: 'destructive',
        });
        return;
      }
    } else {
      if (!LINE_NUMBER_PATTERN.test(lineNumber.trim())) {
        toast({
          title: t('adminProviders.smsErrors.lineInvalid'),
          description: t('adminProviders.smsErrors.lineInvalidHint'),
          variant: 'destructive',
        });
        return;
      }
      if (!/^[0-9]{1,15}$/.test(verifyTemplateId.trim()) || Number(verifyTemplateId.trim()) <= 0) {
        toast({
          title: t('adminProviders.smsErrors.templateIdInvalid'),
          description: t('adminProviders.smsErrors.templateIdInvalidHint'),
          variant: 'destructive',
        });
        return;
      }
      if (!PARAMETER_NAME_PATTERN.test(normalizeParameterName(verifyParameterName))) {
        toast({
          title: t('adminProviders.smsErrors.parameterInvalid'),
          description: t('adminProviders.smsErrors.parameterInvalidHint'),
          variant: 'destructive',
        });
        return;
      }
    }
    if (!keyKept && !apiKey.trim()) {
      toast({
        title: t('adminProviders.smsErrors.keyRequired'),
        description:
          info?.hasApiKey && info.providerName !== vendor
            ? t('adminProviders.smsErrors.keyRequiredSwitch')
            : t('adminProviders.smsErrors.keyRequiredFirst'),
        variant: 'destructive',
      });
      return;
    }
    setSaving(true);
    try {
      const next = await adminSaveSmsProvider(
        vendor === 'telnyx'
          ? {
              providerName: 'telnyx',
              enabled,
              ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
              verifyProfileId: verifyProfileId.trim(),
              channel,
              voiceFallback,
            }
          : vendor === 'kavenegar'
          ? {
              providerName: 'kavenegar',
              enabled,
              ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
              ...(sender.trim() ? { sender: sender.trim() } : {}),
              verifyTemplate,
              voiceFallback,
            }
          : {
              providerName: 'smsir',
              enabled,
              ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
              lineNumber: lineNumber.trim(),
              verifyTemplateId: Number(verifyTemplateId.trim()),
              verifyParameterName: normalizeParameterName(verifyParameterName),
            },
      );
      setInfo(next);
      // The providers' overview says who serves: it reads again.
      onChanged?.();
      setApiKey('');
      setDialogOpen(false);
      // A test spoke of the settings before this save.
      setTestResult(null);
      toast({ title: t('adminProviders.smsCard.saved') });
    } catch (err) {
      toast({
        title: t('adminProviders.smsErrors.saveFailed'),
        description: refusalText(err, t, t('adminProviders.smsErrors.refused')),
        variant: 'destructive',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      setTestResult(await adminTestSmsProvider());
    } catch (err) {
      setTestResult({
        success: false,
        provider: info?.providerName ?? 'unknown',
        error: refusalText(err, t, t('adminProviders.smsErrors.testFailed')),
      });
    } finally {
      setTesting(false);
    }
  };

  const handleDisable = async () => {
    setRemoving(true);
    try {
      setInfo(await adminDeleteSmsProvider());
      onChanged?.();
      setTestResult(null);
      toast({ title: t('adminProviders.smsCard.removed') });
    } catch (err) {
      toast({
        title: t('adminProviders.smsErrors.removeFailed'),
        description: refusalText(err, t, t('settings.errors.generic')),
        variant: 'destructive',
      });
    } finally {
      setRemoving(false);
    }
  };

  return (
    <Card className="bg-card border-border" data-testid="admin-sms-provider-card">
      <CardHeader className="pb-3">
        <div className="flex items-start justify-between gap-2">
          <CardTitle className="text-sm flex items-center gap-2 text-foreground">
            <Smartphone className="h-4 w-4 text-primary" />
            {t('adminProviders.smsCard.title')}
          </CardTitle>
          {info && (
            <div className="flex items-center gap-1.5">
              <Badge variant={info.configured ? 'default' : 'outline'} className="text-[10px]">
                {info.configured ? t('adminProviders.smsCard.configured') : t('adminProviders.smsCard.notConfigured')}
              </Badge>
              <Badge variant={info.enabled ? 'default' : 'secondary'} className="text-[10px]">
                {info.enabled ? t('adminProviders.smsCard.enabled') : t('adminProviders.smsCard.disabled')}
              </Badge>
            </div>
          )}
        </div>
      </CardHeader>

      <CardContent className="space-y-3">
        {loading ? (
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <Loader2 className="h-3.5 w-3.5 animate-spin" /> {t('common.loading')}
          </div>
        ) : !info ? (
          <SettingsUnread failed onRetry={() => void load()} />
        ) : (
          <>
            <div className="space-y-1.5 text-xs">
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground">{t('adminProviders.smsCard.vendor')}</span>
                <span className="text-foreground font-medium">
                  {vendorLabel(info?.providerName ?? 'disabled')}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground">{t('adminProviders.smsCard.credential')}</span>
                {info?.hasApiKey ? (
                  <span className="flex items-center gap-1 text-emerald-500" data-testid="sms-credential-saved">
                    <ShieldCheck className="h-3 w-3" /> {t('adminProviders.smsCard.credentialSaved')}
                  </span>
                ) : (
                  <span className="text-muted-foreground">{t('adminProviders.smsCard.notSet')}</span>
                )}
              </div>
              {info?.providerName === 'telnyx' ? (
                <>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-muted-foreground">{t('adminProviders.smsTelnyx.profileId')}</span>
                    <span className="text-foreground font-mono text-[11px] break-all" dir="ltr" data-testid="sms-telnyx-profile-id">
                      {info.verifyProfileId ?? '—'}
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-muted-foreground">{t('adminProviders.smsTelnyx.channel')}</span>
                    <span className="text-foreground">
                      {info.channel === 'call' ? t('adminProviders.smsTelnyx.channelCall') : t('adminProviders.smsTelnyx.channelSms')}
                    </span>
                  </div>
                  {info.channel !== 'call' && (
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-muted-foreground">{t('adminProviders.smsVoice.label')}</span>
                      <span className="text-foreground" data-testid="sms-voice-fallback">
                        {info.voiceFallback === false ? t('adminProviders.smsVoice.off') : t('adminProviders.smsVoice.on')}
                      </span>
                    </div>
                  )}
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-muted-foreground">{t('adminProviders.smsTelnyx.messageText')}</span>
                    <span className="text-foreground text-end">{t('adminProviders.smsTelnyx.messageTextValue')}</span>
                  </div>
                </>
              ) : info?.providerName === 'smsir' ? (
                <>
                  <div className="flex items-center justify-between">
                    <span className="text-muted-foreground">{t('adminProviders.smsCard.lineNumber')}</span>
                    <span className="text-foreground" data-testid="sms-line-number">{info.lineNumber ?? '—'}</span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-muted-foreground">{t('adminProviders.smsCard.templateId')}</span>
                    <span className="text-foreground">{info.verifyTemplateId ?? '—'}</span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-muted-foreground">{t('adminProviders.smsCard.codeParameter')}</span>
                    <span className="text-foreground">{info.verifyParameterName ?? '—'}</span>
                  </div>
                </>
              ) : (
                <>
                  <div className="flex items-center justify-between">
                    <span className="text-muted-foreground">{t('adminProviders.smsCard.template')}</span>
                    <span className="text-foreground">{info?.verifyTemplate ?? '—'}</span>
                  </div>
                  {info?.sender && (
                    <div className="flex items-center justify-between">
                      <span className="text-muted-foreground">{t('adminProviders.smsCard.defaultSender')}</span>
                      <span className="text-foreground">{info.sender}</span>
                    </div>
                  )}
                  {info?.providerName === 'kavenegar' && (
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-muted-foreground">{t('adminProviders.smsVoice.label')}</span>
                      <span className="text-foreground" data-testid="sms-voice-fallback">
                        {info.voiceFallback === false ? t('adminProviders.smsVoice.off') : t('adminProviders.smsVoice.on')}
                      </span>
                    </div>
                  )}
                </>
              )}
            </div>

            {testResult && (
              <div
                className={`rounded-md border p-2 text-xs ${
                  testResult.success ? 'border-emerald-500/40 text-emerald-500' : 'border-destructive/40 text-destructive'
                }`}
                data-testid="sms-test-result"
              >
                {testResult.success ? (
                  <div className="space-y-0.5">
                    <span className="flex items-center gap-1">
                      <CheckCircle2 className="h-3 w-3" /> {t('adminProviders.smsCard.connectionOk', { ms: testResult.latencyMs ?? 0 })}
                    </span>
                    {testResult.provider === 'telnyx' ? (
                      <span className="flex items-center gap-1 text-foreground" data-testid="sms-test-profile">
                        <ShieldCheck className="h-3 w-3" />
                        {t('adminProviders.smsTelnyx.testProfile', { name: testResult.profileName ?? '—' })}
                      </span>
                    ) : (
                    <span className="flex items-center gap-1 text-foreground">
                      <Wallet className="h-3 w-3" />{' '}
                      <span data-testid="sms-test-balance">
                        {t('adminProviders.smsTest.balance', { amount: providerBalanceText(testResult.provider, testResult.balance, testResult.currency, locale, edition) })}
                      </span>
                      {testResult.accountType ? ` · ${testResult.accountType}` : ''}
                    </span>
                    )}
                  </div>
                ) : (
                  <span className="flex items-center gap-1">
                    <XCircle className="h-3 w-3" /> {testResult.error ? readableError(testResult.error, t('adminProviders.smsErrors.testFailed')) : t('adminProviders.smsErrors.testFailed')}
                  </span>
                )}
              </div>
            )}

            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" onClick={openDialog}>{t('adminProviders.smsCard.configure')}</Button>
              <Button size="sm" variant="outline" onClick={handleTest} disabled={testing || !info?.configured}>
                {testing ? <Loader2 className="h-3.5 w-3.5 animate-spin me-1" /> : null}
                {t('adminProviders.smsCard.test')}
              </Button>
              {info?.configured && (
                <Button size="sm" variant="ghost" className="text-destructive" onClick={() => setRemoveOpen(true)} disabled={removing}>
                  {t('adminProviders.smsCard.remove')}
                </Button>
              )}
            </div>

            {comingSoon.length > 0 && (
              <div className="pt-1">
                <p className="text-[10px] uppercase tracking-wide text-muted-foreground mb-1">{t('adminProviders.smsCard.comingSoon')}</p>
                <div className="flex flex-wrap gap-1">
                  {comingSoon.map((v) => (
                    <Badge key={v.name} variant="outline" className="text-[9px] opacity-60" data-testid={`sms-vendor-soon-${v.name}`}>
                      {v.label}
                    </Badge>
                  ))}
                </div>
              </div>
            )}
          </>
        )}
      </CardContent>

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-sm">
              <Smartphone className="h-4 w-4 text-primary" /> {t('adminProviders.smsCard.dialogTitle')}
            </DialogTitle>
            <DialogDescription className="text-xs">
              {offered.includes('telnyx') && !offered.includes('kavenegar')
                ? t('adminProviders.smsTelnyx.dialogDescription')
                : t('adminProviders.smsCard.dialogDescription')}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label className="text-xs">{t('adminProviders.smsCard.vendor')}</Label>
              <div className={`grid gap-2 ${offered.length > 1 ? 'grid-cols-2' : 'grid-cols-1'}`}>
                {offered.map((name) => (
                  <Button
                    key={name}
                    type="button"
                    size="sm"
                    variant={vendor === name ? 'default' : 'outline'}
                    className="text-xs"
                    data-testid={`sms-vendor-select-${name}`}
                    onClick={() => setVendor(name)}
                  >
                    {vendorLabel(name)}
                  </Button>
                ))}
              </div>
              {activeVendorSchema?.docsUrl && (
                <a href={activeVendorSchema.docsUrl} target="_blank" rel="noreferrer"
                  className="flex items-center gap-1 text-[11px] text-primary hover:underline">
                  {t('adminProviders.smsCard.docs')} <ExternalLink className="h-3 w-3" />
                </a>
              )}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="sms-api-key" className="text-xs">{t('adminProviders.smsCard.apiKey')}</Label>
              <Input
                id="sms-api-key"
                type="password"
                autoComplete="off"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder={keyKept ? t('adminProviders.smsCard.keepKey') : t('adminProviders.smsCard.required')}
              />
              {keyKept ? (
                <p className="flex items-center gap-1 text-[11px] text-emerald-500">
                  <ShieldCheck className="h-3 w-3" /> {t('adminProviders.smsCard.credentialSaved')}
                </p>
              ) : info?.hasApiKey ? (
                <p className="text-[11px] text-amber-500" data-testid="sms-switch-key-warning">
                  {t('adminProviders.smsCard.switchNeedsKey')}
                </p>
              ) : null}
            </div>

            {vendor === 'telnyx' ? (
            <>
            <p className="text-[11px] text-muted-foreground -mt-1.5">{t('adminProviders.smsTelnyx.apiKeyHint')}</p>
            <div className="space-y-1.5">
              <Label htmlFor="sms-telnyx-profile" className="text-xs">{t('adminProviders.smsTelnyx.profileId')}</Label>
              <Input
                id="sms-telnyx-profile"
                value={verifyProfileId}
                onChange={(e) => setVerifyProfileId(e.target.value)}
                placeholder="00000000-0000-0000-0000-000000000000"
                dir="ltr"
                autoComplete="off"
                className="font-mono text-xs"
              />
              <p className="text-[11px] text-muted-foreground">{t('adminProviders.smsTelnyx.profileIdHint')}</p>
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs">{t('adminProviders.smsTelnyx.channel')}</Label>
              <div className="grid grid-cols-2 gap-2">
                {(['sms', 'call'] as const).map((c) => (
                  <Button
                    key={c}
                    type="button"
                    size="sm"
                    variant={channel === c ? 'default' : 'outline'}
                    className="text-xs"
                    data-testid={`sms-telnyx-channel-${c}`}
                    onClick={() => setChannel(c)}
                  >
                    {c === 'call' ? t('adminProviders.smsTelnyx.channelCall') : t('adminProviders.smsTelnyx.channelSms')}
                  </Button>
                ))}
              </div>
            </div>

            <p className="rounded-md border border-border bg-muted/40 p-2 text-[11px] text-muted-foreground" data-testid="sms-telnyx-template-note">
              {t('adminProviders.smsTelnyx.templateNote')}
            </p>
            </>
            ) : vendor === 'kavenegar' ? (
            <>
            <div className="space-y-1.5">
              <Label htmlFor="sms-template" className="text-xs">{t('adminProviders.smsCard.otpTemplate')}</Label>
              <Input
                id="sms-template"
                value={verifyTemplate}
                onChange={(e) => setVerifyTemplate(e.target.value)}
                placeholder="verifyLogin"
              />
              <p className="text-[11px] text-muted-foreground">
                {t('adminProviders.smsCard.otpTemplateHint')}
              </p>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="sms-sender" className="text-xs">{t('adminProviders.smsCard.senderOptional')}</Label>
              <Input
                id="sms-sender"
                value={sender}
                onChange={(e) => setSender(e.target.value)}
                placeholder="10008663"
              />
              <p className="text-[11px] text-muted-foreground">
                {t('adminProviders.smsCard.senderHint')}
              </p>
            </div>
            </>
            ) : (
            <>
            <div className="space-y-1.5">
              <Label htmlFor="sms-line-number" className="text-xs">{t('adminProviders.smsCard.lineLabel')}</Label>
              <Input
                id="sms-line-number"
                value={lineNumber}
                onChange={(e) => setLineNumber(e.target.value)}
                placeholder="30007732"
                inputMode="numeric"
              />
              <p className="text-[11px] text-muted-foreground">
                {t('adminProviders.smsCard.lineHint')}
              </p>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="sms-template-id" className="text-xs">{t('adminProviders.smsCard.templateIdLabel')}</Label>
              <Input
                id="sms-template-id"
                value={verifyTemplateId}
                onChange={(e) => setVerifyTemplateId(e.target.value)}
                placeholder="100000"
                inputMode="numeric"
              />
              <p className="text-[11px] text-muted-foreground">
                {t('adminProviders.smsCard.templateIdHint')}
              </p>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="sms-parameter-name" className="text-xs">{t('adminProviders.smsCard.parameterLabel')}</Label>
              <Input
                id="sms-parameter-name"
                value={verifyParameterName}
                onChange={(e) => setVerifyParameterName(e.target.value)}
                placeholder="CODE"
              />
              <p className="text-[11px] text-muted-foreground">
                {t('adminProviders.smsCard.parameterHint')}
              </p>
            </div>
            </>
            )}

            {(vendor === 'kavenegar' || (vendor === 'telnyx' && channel === 'sms')) && (
              <div className="flex items-start justify-between gap-3 rounded-md border border-border px-3 py-2">
                <div className="space-y-0.5">
                  <Label htmlFor="sms-voice-fallback" className="text-xs">{t('adminProviders.smsVoice.label')}</Label>
                  <p className="text-[11px] text-muted-foreground">{t('adminProviders.smsVoice.hint')}</p>
                </div>
                <Switch
                  id="sms-voice-fallback"
                  checked={voiceFallback}
                  onCheckedChange={setVoiceFallback}
                  data-testid="sms-voice-fallback-switch"
                />
              </div>
            )}

            <div className="flex items-center justify-between rounded-md border border-border px-3 py-2">
              <Label htmlFor="sms-enabled" className="text-xs">{t('adminProviders.smsCard.enabled')}</Label>
              <Switch id="sms-enabled" checked={enabled} onCheckedChange={setEnabled} />
            </div>
          </div>

          <DialogFooter>
            <Button size="sm" variant="ghost" onClick={() => setDialogOpen(false)}>{t('adminProviders.smsCard.cancel')}</Button>
            <Button size="sm" onClick={handleSave} disabled={saving}>
              {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin me-1" /> : null} {t('adminProviders.smsCard.save')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmRemoveDialog
        open={removeOpen}
        onOpenChange={setRemoveOpen}
        title={t('adminProviders.confirmRemove.title', { name: t('adminProviders.types.sms.label') })}
        description={t('adminProviders.confirmRemove.credentials')}
        onConfirm={() => void handleDisable()}
      />
    </Card>
  );
}
