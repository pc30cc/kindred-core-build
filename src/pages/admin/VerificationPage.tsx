import { useEffect, useId, useMemo, useState, type ElementType } from 'react';
import { Tabs, TabsContent } from '@/components/ui/tabs';
import { AdminPageHeader, AdminPanel, AdminTabsList, AdminTabsTrigger, StatTile, StatusPill, type Tone } from '@/components/admin/AdminUi';
import { cn } from '@/lib/utils';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from '@/components/ui/dialog';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import {
  ShieldOff, ShieldCheck, Database, Mail, MessageSquare, KeyRound, RotateCcw, Activity, ListChecks, Eye, History,
  Pencil, Info, Check, Minus,
} from 'lucide-react';
import { useTranslation, type TranslationKey } from '@/i18n';
import { LoadFailed } from '@/components/admin/LoadFailed';
import { formatPattern as format } from '@/lib/date';
import {
  useVerificationOverview, useVerificationPurpose, useUpdatePurposeSettings, useResetPurposeSettings,
  useVerificationAudit, useTemplatePreview, useVerificationEmailPreview, VerificationAdminApiError,
  type VerificationPurpose, type PurposeOverview, type PlatformCeilings, type ProviderReadinessState,
  type PurposeBaseline,
} from '@/hooks/useVerificationAdmin';
import type { Locale } from '@/i18n/config';


const CHANNELS: Record<VerificationPurpose, 'email' | 'sms' | 'emailAndSms'> = {
  signup_email: 'email',
  signup_phone: 'sms',
  password_reset: 'email',
  login_step_up: 'emailAndSms',
  change_email: 'email',
  change_phone: 'sms',
  sensitive_action: 'emailAndSms',
  workspace_invitation: 'emailAndSms',
};

function newRequestId(): string {
  return typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `req-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function GateBadge({ ok, label }: { ok: boolean; label: string }) {
  return <StatusPill tone={ok ? 'success' : 'neutral'} icon={ok ? Check : Minus}>{label}</StatusPill>;
}

export default function AdminVerificationPage() {
  const { t, locale, dir } = useTranslation();
  const [tab, setTab] = useState('overview');
  const [editingPurpose, setEditingPurpose] = useState<VerificationPurpose | null>(null);
  const [auditFilter, setAuditFilter] = useState<VerificationPurpose | 'all'>('all');
  const [previewLocale, setPreviewLocale] = useState<Locale>(locale);

  const overview = useVerificationOverview();
  const audit = useVerificationAudit({ purpose: auditFilter === 'all' ? undefined : auditFilter, limit: 50 });
  const preview = useTemplatePreview();
  const emailPreview = useVerificationEmailPreview(previewLocale);

  useEffect(() => {
    preview.mutate(previewLocale);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [previewLocale]);

  const purposeName = (p: string) => t(`admin.verification.purposeNames.${p}` as TranslationKey);
  const purposeDesc = (p: string) => t(`admin.verification.purposeDescriptions.${p}` as TranslationKey);
  const channelLabel = (p: VerificationPurpose) => t(`admin.verification.channel.${CHANNELS[p]}` as TranslationKey);

  const activePurposes = useMemo(
    () => (overview.data?.readiness.purposes ?? []).filter((p) => p.effectiveEnabled).map((p) => p.purpose),
    [overview.data],
  );

  const readiness = overview.data?.readiness;
  const purposes = overview.data?.purposes ?? [];
  const providerText = (kind: 'email' | 'sms', s: ProviderReadinessState) =>
    t(`admin.verification.readiness.${kind}${s === 'configured' ? 'Ok' : s === 'unconfigured' ? 'Missing' : s === 'invalid' ? 'Invalid' : 'Unavailable'}` as TranslationKey);
  const cryptoText = readiness?.status === 'error'
    ? `${t('admin.verification.readiness.cryptoError')}${readiness.cryptoErrorCode ? ` (${readiness.cryptoErrorCode})` : ''}`
    : readiness?.pepperConfigured
      ? t('admin.verification.readiness.cryptoConfigured')
      : t('admin.verification.readiness.cryptoUnconfigured');
  const cryptoTone: Tone = readiness?.status === 'error' ? 'danger' : readiness?.pepperConfigured ? 'success' : 'neutral';
  const PT = {
    purpose: t('admin.verification.table.purpose'),
    channel: t('admin.verification.table.channel'),
    admin: t('admin.verification.table.adminConfigured'),
    consumer: t('admin.verification.table.consumerReady'),
    deployment: t('admin.verification.table.deploymentReady'),
    effective: t('admin.verification.table.effective'),
    updated: t('admin.verification.table.updated'),
    actions: t('admin.verification.table.actions'),
    time: t('admin.verification.audit.timestamp'),
    action: t('admin.verification.audit.action'),
    actor: t('admin.verification.audit.actor'),
    locale: t('admin.verification.audit.locale'),
  };

  return (
    <div className="space-y-6" dir={dir}>
      <AdminPageHeader
        icon={ShieldCheck}
        title={t('admin.verification.title')}
        description={t('admin.verification.subtitle')}
        meta={overview.data ? (
          activePurposes.length > 0
            ? <StatusPill tone="success" icon={ShieldCheck}>{t('adminPages.securityVerify.activeCount', { count: String(activePurposes.length), total: String(purposes.length) })}</StatusPill>
            : <StatusPill tone="warning" icon={ShieldOff}>{t('admin.verification.table.effectiveDormant')}</StatusPill>
        ) : undefined}
      />

      {activePurposes.length > 0 ? (
        <div role="status" className="flex items-start gap-3 rounded-xl border border-success/30 bg-success/5 p-4 shadow-sm">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-success/10 text-success"><ShieldCheck className="h-4 w-4" /></span>
          <div className="min-w-0 text-sm">
            <p className="font-semibold text-foreground">{t('admin.verification.bannerActive.title')}</p>
            <p className="mt-0.5 text-muted-foreground">{t('admin.verification.bannerActive.description')}</p>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {activePurposes.map((p) => <StatusPill key={p} tone="success">{purposeName(p)}</StatusPill>)}
            </div>
          </div>
        </div>
      ) : overview.data && (
        <div role="status" className="flex items-start gap-3 rounded-xl border border-warning/40 bg-warning/5 p-4 shadow-sm">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-warning/15 text-warning"><ShieldOff className="h-4 w-4" /></span>
          <div className="min-w-0 text-sm">
            <p className="font-semibold text-foreground">{t('admin.verification.banner.title')}</p>
            <p className="mt-0.5 text-muted-foreground">{t('admin.verification.banner.description')}</p>
          </div>
        </div>
      )}

      <Tabs value={tab} onValueChange={setTab} className="space-y-4">
        <AdminTabsList>
          <AdminTabsTrigger value="overview"><Activity className="h-4 w-4" />{t('admin.verification.tabOverview')}</AdminTabsTrigger>
          <AdminTabsTrigger value="purposes"><ListChecks className="h-4 w-4" />{t('admin.verification.tabPurposes')}</AdminTabsTrigger>
          <AdminTabsTrigger value="preview"><Eye className="h-4 w-4" />{t('admin.verification.preview.title')}</AdminTabsTrigger>
          <AdminTabsTrigger value="audit"><History className="h-4 w-4" />{t('admin.verification.tabAudit')}</AdminTabsTrigger>
        </AdminTabsList>

        <TabsContent value="overview" className="mt-0 space-y-4">
          {/* Nothing about the deployment is known until it answers. */}
          {overview.isError && !overview.data ? <LoadFailed onRetry={() => void overview.refetch()} /> : (<>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <ReadinessTile
              icon={Database}
              label={t('admin.verification.readiness.database')}
              tone={readiness?.databaseAvailable ? 'success' : 'neutral'}
              text={readiness?.databaseAvailable ? t('admin.verification.readiness.databaseOk') : t('admin.verification.readiness.databaseError')}
              loading={overview.isLoading}
            />
            <ReadinessTile
              icon={Mail}
              label={t('admin.verification.readiness.email')}
              tone={providerTone(readiness?.emailProviderStatus ?? 'unconfigured')}
              text={providerText('email', readiness?.emailProviderStatus ?? 'unconfigured')}
              loading={overview.isLoading}
            />
            <ReadinessTile
              icon={MessageSquare}
              label={t('admin.verification.readiness.sms')}
              tone={providerTone(readiness?.smsProviderStatus ?? 'unconfigured')}
              text={providerText('sms', readiness?.smsProviderStatus ?? 'unconfigured')}
              loading={overview.isLoading}
            />
          </div>

          <AdminPanel
            icon={KeyRound}
            tone="violet"
            title={t('admin.verification.readiness.crypto')}
            description={t('admin.verification.readiness.title')}
            action={readiness && <StatusPill tone={cryptoTone}>{cryptoText}</StatusPill>}
          >
            <dl className="grid gap-px overflow-hidden rounded-lg border bg-border sm:grid-cols-3">
              <KeyFigure label={t('admin.verification.readiness.currentKeyVersion')} value={!readiness ? '—' : readiness.currentKeyVersion ?? t('admin.verification.readiness.none')} />
              <KeyFigure label={t('admin.verification.readiness.stableIndexVersion')} value={readiness?.stableIndexKeyVersion ?? '—'} />
              <KeyFigure label={t('admin.verification.readiness.configuredVersions')} value={!readiness ? '—' : readiness.configuredKeyVersions.length ? readiness.configuredKeyVersions.join(', ') : t('admin.verification.readiness.none')} />
            </dl>
          </AdminPanel>
          </>)}
        </TabsContent>

        <TabsContent value="purposes" className="mt-0">
          <AdminPanel flush icon={ListChecks} title={t('admin.verification.tabPurposes')} description={t('adminPages.securityVerify.purposesHint')}>
            <Table className="admin-table-cards">
              <TableHeader>
                <TableRow>
                  <TableHead>{PT.purpose}</TableHead>
                  <TableHead>{PT.channel}</TableHead>
                  <TableHead>{PT.admin}</TableHead>
                  <TableHead>{PT.consumer}</TableHead>
                  <TableHead>{PT.deployment}</TableHead>
                  <TableHead>{PT.effective}</TableHead>
                  <TableHead>{PT.updated}</TableHead>
                  <TableHead className="text-end">{PT.actions}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {overview.isError && !overview.data ? (
                  <TableRow><TableCell colSpan={8}><LoadFailed onRetry={() => void overview.refetch()} /></TableCell></TableRow>
                ) : !overview.data && (
                  <TableRow><TableCell colSpan={8} className="py-8 text-center text-muted-foreground">{t('admin.verification.preview.loading')}</TableCell></TableRow>
                )}
                {purposes.map((o) => (
                  <TableRow key={o.purpose}>
                    <TableCell data-primary data-label={PT.purpose} className="min-w-[220px] max-md:min-w-0">
                      <div className="min-w-0">
                        <div className="font-medium">{purposeName(o.purpose)}</div>
                        <div className="text-xs text-muted-foreground">{purposeDesc(o.purpose)}</div>
                      </div>
                    </TableCell>
                    <TableCell data-label={PT.channel} className="whitespace-nowrap text-sm">{channelLabel(o.purpose)}</TableCell>
                    <TableCell data-label={PT.admin}><YesNoBadge value={o.gates.adminEnabled} t={t} /></TableCell>
                    <TableCell data-label={PT.consumer}><YesNoBadge value={o.gates.consumerImplemented} t={t} /></TableCell>
                    <TableCell data-label={PT.deployment}><YesNoBadge value={o.gates.deploymentAllowlisted} t={t} /></TableCell>
                    <TableCell data-label={PT.effective}>
                      {o.gates.effectiveEnabled
                        ? <StatusPill tone="success" icon={ShieldCheck}>{t('admin.verification.table.effectiveActive')}</StatusPill>
                        : <StatusPill tone="neutral" icon={ShieldOff}>{t('admin.verification.table.effectiveDormant')}</StatusPill>}
                    </TableCell>
                    <TableCell data-label={PT.updated} className="whitespace-nowrap text-xs text-muted-foreground">
                      {o.settings.updatedAt ? format(new Date(o.settings.updatedAt), 'yyyy-MM-dd HH:mm') : t('admin.verification.table.never')}
                    </TableCell>
                    <TableCell className="text-end">
                      <Button size="sm" variant="outline" onClick={() => setEditingPurpose(o.purpose)}>
                        <Pencil className="me-1.5 h-3.5 w-3.5" />
                        {t('admin.verification.table.edit')}
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </AdminPanel>
        </TabsContent>

        <TabsContent value="preview" className="mt-0 space-y-4">
          <AdminPanel
            icon={Eye}
            tone="sky"
            title={t('admin.verification.preview.title')}
            description={t('admin.verification.preview.description')}
            action={(
              <div className="flex items-center gap-2">
                <Label className="text-xs text-muted-foreground">{t('admin.verification.preview.locale')}</Label>
                <Select value={previewLocale} onValueChange={(v) => setPreviewLocale(v as Locale)}>
                  <SelectTrigger className="h-9 w-36"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="en">English</SelectItem>
                    <SelectItem value="fa">فارسی</SelectItem>
                    <SelectItem value="tr">Türkçe</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            )}
          >
            <p className="mb-4 flex items-start gap-2 rounded-lg border border-dashed bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
              <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{t('admin.verification.preview.fakeCodeNotice')}</span>
            </p>
            <div className="grid gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
              <section className="min-w-0 space-y-3 rounded-xl border p-3 sm:p-4">
                <h3 className="flex items-center gap-2 text-sm font-semibold"><Mail className="h-4 w-4 text-muted-foreground" />{t('admin.verification.readiness.email')}</h3>
                <p className="text-xs text-muted-foreground">{t('admin.verification.preview.emailTemplateNote')}</p>
                {emailPreview.locale && emailPreview.locale !== previewLocale ? (
                  <p className="text-xs text-warning" data-testid="verification-email-sent-in">
                    {t('admin.verification.preview.emailSentIn', { language: t(`admin.brandingPage.languages.${emailPreview.locale}` as TranslationKey) })}
                  </p>
                ) : null}
                {emailPreview.isLoading ? (
                  <p className="text-sm text-muted-foreground">{t('admin.verification.preview.loading')}</p>
                ) : emailPreview.isError ? (
                  <p className="text-sm text-destructive">{t('admin.verification.preview.emailFailed')}</p>
                ) : emailPreview.data ? (
                  <>
                    <div className="text-xs font-medium text-muted-foreground">{t('admin.verification.preview.emailSubject')}</div>
                    <div className="rounded-lg border bg-muted/30 px-3 py-2 text-sm font-medium [overflow-wrap:anywhere]" dir={emailPreview.locale === 'fa' ? 'rtl' : 'ltr'}>{emailPreview.data.subject}</div>
                    <div className="text-xs font-medium text-muted-foreground">{t('admin.verification.preview.emailText')}</div>
                    <pre className="max-h-64 overflow-auto whitespace-pre-wrap rounded-lg border bg-muted/30 px-3 py-2 font-sans text-sm [overflow-wrap:anywhere]" dir={emailPreview.locale === 'fa' ? 'rtl' : 'ltr'}>{emailPreview.data.text}</pre>
                    <div className="text-xs font-medium text-muted-foreground">{t('admin.verification.preview.emailHtml')}</div>
                    {/*
                      A fully locked-down sandbox: no script execution, no
                      origin-equivalent access to this app's cookies or
                      storage, no top-level navigation, no form submission,
                      no popups — this renders the mail made from a Super
                      Admin's template (the email core's render, as it is
                      sent), so an empty sandbox allow-list is deliberate and
                      must stay empty. The frame cannot be measured from
                      here (its origin is opaque), so it is tall and scrolls.
                      Proven by a static test (adminPreviewSandbox.test.ts)
                      that fails the build if any allow-* token appears.
                    */}
                    <iframe
                      title={t('admin.verification.preview.iframeTitle')}
                      sandbox=""
                      className="h-[640px] w-full rounded-lg border bg-white"
                      srcDoc={emailPreview.data.html}
                    />
                  </>
                ) : null}
              </section>
              <section className="min-w-0 space-y-3 self-start rounded-xl border p-3 sm:p-4">
                <h3 className="flex items-center gap-2 text-sm font-semibold"><MessageSquare className="h-4 w-4 text-muted-foreground" />{t('admin.verification.preview.smsText')}</h3>
                {preview.isPending ? (
                  <p className="text-sm text-muted-foreground">{t('admin.verification.preview.loading')}</p>
                ) : preview.data ? (
                  <>
                    {preview.data.sms.providerTemplated ? (
                      <p className="text-xs text-muted-foreground">{t('admin.verification.preview.smsProviderTemplatedNotice')}</p>
                    ) : null}
                    <div className="max-w-sm rounded-2xl rounded-ss-sm bg-muted px-3.5 py-2.5 text-sm [overflow-wrap:anywhere]" dir={previewLocale === 'fa' ? 'rtl' : 'ltr'}>{preview.data.sms.text}</div>
                  </>
                ) : null}
              </section>
            </div>
          </AdminPanel>
        </TabsContent>

        <TabsContent value="audit" className="mt-0 space-y-4">
          <AdminPanel
            flush
            icon={History}
            tone="neutral"
            title={t('admin.verification.audit.title')}
            action={(
              <div className="flex min-w-0 items-center gap-2">
                <Label className="shrink-0 text-xs text-muted-foreground">{t('admin.verification.audit.filterByPurpose')}</Label>
                <Select value={auditFilter} onValueChange={(v) => setAuditFilter(v as VerificationPurpose | 'all')}>
                  <SelectTrigger className="h-9 w-56 max-w-full"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">{t('admin.verification.audit.allPurposes')}</SelectItem>
                    {Object.keys(CHANNELS).map((p) => (
                      <SelectItem key={p} value={p}>{purposeName(p)}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
          >
            <Table className="admin-table-cards">
              <TableHeader>
                <TableRow>
                  <TableHead>{PT.purpose}</TableHead>
                  <TableHead>{PT.time}</TableHead>
                  <TableHead>{PT.action}</TableHead>
                  <TableHead>{PT.actor}</TableHead>
                  <TableHead>{PT.locale}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {audit.isError && !audit.data && (
                  <TableRow><TableCell colSpan={5}><LoadFailed onRetry={() => void audit.refetch()} /></TableCell></TableRow>
                )}
                {audit.data?.rows.length === 0 && (
                  <TableRow><TableCell colSpan={5} className="py-10 text-center text-sm text-muted-foreground">
                    <History className="mx-auto mb-2 h-8 w-8 opacity-50" />
                    {t('admin.verification.audit.noRows')}
                  </TableCell></TableRow>
                )}
                {(audit.data?.rows ?? []).map((row) => (
                  <TableRow key={row.id}>
                    <TableCell data-primary data-label={PT.purpose} className="font-medium">{purposeName(row.purpose)}</TableCell>
                    <TableCell data-label={PT.time} className="whitespace-nowrap text-xs text-muted-foreground">{format(new Date(row.createdAt), 'yyyy-MM-dd HH:mm')}</TableCell>
                    <TableCell data-label={PT.action}>
                      {row.action === 'update'
                        ? <StatusPill tone="info" icon={Pencil}>{t('admin.verification.audit.actionUpdate')}</StatusPill>
                        : <StatusPill tone="warning" icon={RotateCcw}>{t('admin.verification.audit.actionReset')}</StatusPill>}
                    </TableCell>
                    <TableCell data-label={PT.actor} className="text-xs max-md:[overflow-wrap:anywhere]" title={row.actorEmail ?? row.actorProfileId ?? undefined}><bdi>{row.actorName || row.actorEmail || row.actorProfileId || t('admin.verification.audit.unknownActor')}</bdi></TableCell>
                    <TableCell data-label={PT.locale} className="text-xs uppercase"><bdi>{row.locale ?? '—'}</bdi></TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </AdminPanel>
        </TabsContent>
      </Tabs>

      {editingPurpose && (
        <PurposeEditorDialog
          purpose={editingPurpose}
          platformCeilings={overview.data?.platformCeilings}
          onClose={() => setEditingPurpose(null)}
        />
      )}
    </div>
  );
}

/**
 * Providers are one of FOUR safe states, never a boolean — a stored
 * provider_name with no usable credential ('invalid') and a readiness
 * check that could not reach the database ('unavailable') both need to
 * read differently from 'configured' and from 'unconfigured'.
 */
function providerTone(state: ProviderReadinessState): Tone {
  return state === 'configured' ? 'success' : state === 'invalid' || state === 'unavailable' ? 'danger' : 'neutral';
}

const READINESS_DOT: Record<Tone, string> = {
  success: 'bg-success', danger: 'bg-destructive', warning: 'bg-warning', info: 'bg-primary', neutral: 'bg-muted-foreground/50',
};

function ReadinessTile({ icon, label, tone, text, loading }: { icon: ElementType; label: string; tone: Tone; text: string; loading?: boolean }) {
  return (
    <StatTile
      icon={icon}
      tone={tone}
      label={label}
      loading={loading}
      value={(
        <span className="flex items-start gap-2 text-sm font-semibold sm:text-base">
          <span className={cn('mt-[0.45em] h-2 w-2 shrink-0 rounded-full', READINESS_DOT[tone])} aria-hidden />
          {text}
        </span>
      )}
    />
  );
}

function KeyFigure({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="min-w-0 bg-card px-4 py-3">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-1 font-mono text-sm font-semibold [overflow-wrap:anywhere]"><bdi>{value}</bdi></dd>
    </div>
  );
}

function YesNoBadge({ value, t }: { value: boolean; t: (k: TranslationKey) => string }) {
  return <GateBadge ok={value} label={value ? t('admin.verification.table.yes') : t('admin.verification.table.no')} />;
}

function PurposeEditorDialog({
  purpose, platformCeilings, onClose,
}: { purpose: VerificationPurpose; platformCeilings?: PlatformCeilings; onClose: () => void }) {
  const { t, locale } = useTranslation();
  const detail = useVerificationPurpose(purpose);
  const updateMutation = useUpdatePurposeSettings();
  const resetMutation = useResetPurposeSettings();
  const [confirmReset, setConfirmReset] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [form, setForm] = useState<ReturnType<typeof buildFormState> | null>(null);

  useEffect(() => {
    if (detail.data) setForm(buildFormState(detail.data.settings, locale));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detail.data?.settings.revision]);

  const gates = detail.data?.gates;
  const ceilings = platformCeilings ?? detail.data?.platformCeilings;
  const baseline = detail.data?.baseline;

  const weakeningFields = useMemo(
    () => (form && baseline ? computeWeakeningFields(form, baseline) : new Set<string>()),
    [form, baseline],
  );
  const hasWeakening = weakeningFields.size > 0;

  const errorMessage = useMemo(() => {
    if (!error) return null;
    return t(`admin.verification.errors.${error}` as TranslationKey) !== `admin.verification.errors.${error}`
      ? t(`admin.verification.errors.${error}` as TranslationKey)
      : t('admin.verification.errors.generic');
  }, [error, t]);

  if (!form || !detail.data) {
    return (
      <Dialog open onOpenChange={(open) => !open && onClose()}>
        <DialogContent><DialogHeader><DialogTitle>{t('admin.verification.editor.title', { purpose })}</DialogTitle></DialogHeader></DialogContent>
      </Dialog>
    );
  }

  async function handleSave() {
    if (!form) return;
    // Belt-and-suspenders: the Save button is already disabled while
    // hasWeakening is true, but never rely on a disabled button alone —
    // the server and database independently re-validate the same rule
    // regardless (see migration 100), so this is purely a fast, clear,
    // localized failure instead of a round-trip to find out.
    if (hasWeakening) {
      setError('POLICY_WEAKENING_NOT_ALLOWED');
      return;
    }
    setError(null);
    try {
      await updateMutation.mutateAsync({
        purpose,
        payload: {
          requestId: newRequestId(),
          expectedRevision: detail.data!.settings.revision,
          adminEnabled: form.adminEnabled,
          otpLength: form.otpLength,
          otpTtlSeconds: form.otpTtlSeconds,
          maxVerificationAttempts: form.maxVerificationAttempts,
          resendCooldownSeconds: form.resendCooldownSeconds,
          maxSendsPerWindow: form.maxSendsPerWindow,
          rateWindowSeconds: form.rateWindowSeconds,
          proofTtlSeconds: form.proofTtlSeconds,
          globalRateLimitEnabled: form.globalRateLimitEnabled,
          globalRateLimitMaxPerWindow: form.globalRateLimitEnabled ? form.globalRateLimitMaxPerWindow : null,
          globalRateLimitWindowSeconds: form.globalRateLimitEnabled ? form.globalRateLimitWindowSeconds : null,
          defaultLocale: form.defaultLocale,
          locale,
        },
      });
      onClose();
    } catch (err) {
      setError(err instanceof VerificationAdminApiError ? err.code : 'generic');
    }
  }

  async function handleReset() {
    setError(null);
    try {
      await resetMutation.mutateAsync({ purpose, requestId: newRequestId(), expectedRevision: detail.data!.settings.revision, locale });
      setConfirmReset(false);
      onClose();
    } catch (err) {
      setError(err instanceof VerificationAdminApiError ? err.code : 'generic');
    }
  }

  const adminEnabledBlocked = !gates?.consumerImplemented || !gates?.deploymentAllowlisted;

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[85vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t('admin.verification.editor.title', { purpose: t(`admin.verification.purposeNames.${purpose}` as TranslationKey) })}</DialogTitle>
          <DialogDescription>{t('admin.verification.editor.description')}</DialogDescription>
        </DialogHeader>

        {errorMessage && <Alert variant="destructive"><AlertDescription>{errorMessage}</AlertDescription></Alert>}
        {hasWeakening && (
          <Alert variant="destructive">
            <AlertDescription>
              {t('admin.verification.editor.weakeningBlocked', { count: String(weakeningFields.size) })}
            </AlertDescription>
          </Alert>
        )}

        <div className="space-y-4">
          <div className="rounded-lg border p-3 space-y-2">
            <div className="text-sm font-medium">{t('admin.verification.editor.gatesTitle')}</div>
            <div className="flex flex-wrap gap-2">
              <GateBadge ok={!!gates?.adminEnabled} label={t('admin.verification.editor.gateAdmin')} />
              <GateBadge ok={!!gates?.consumerImplemented} label={t('admin.verification.editor.gateConsumer')} />
              <GateBadge ok={!!gates?.deploymentAllowlisted} label={t('admin.verification.editor.gateDeployment')} />
              <GateBadge ok={!!gates?.databaseEnabled} label={t('admin.verification.editor.gateDatabase')} />
              <GateBadge ok={!!gates?.effectiveEnabled} label={t('admin.verification.editor.gateEffective')} />
            </div>
          </div>

          <div className="flex items-center justify-between gap-3 rounded-lg border p-3">
            <div className="min-w-0">
              <Label htmlFor="admin-enabled">{t('admin.verification.editor.adminEnabled')}</Label>
              <p className="text-xs text-muted-foreground mt-1">
                {adminEnabledBlocked ? t('admin.verification.editor.adminEnabledHintBlocked') : t('admin.verification.editor.adminEnabledHintOk')}
              </p>
            </div>
            <Switch
              id="admin-enabled"
              checked={form.adminEnabled}
              disabled={adminEnabledBlocked}
              onCheckedChange={(v) => setForm({ ...form, adminEnabled: v })}
            />
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <NumberField
              label={t('admin.verification.editor.otpLength')}
              ceilingLabel={t('admin.verification.editor.ceiling', { value: String(ceilings?.otpLength ?? '') })}
              baselineLabel={baseline ? t('admin.verification.editor.baselineFloor', { value: String(baseline.otpLength) }) : undefined}
              invalid={weakeningFields.has('otpLength')} invalidMessage={t('admin.verification.editor.weakeningField')}
              value={form.otpLength} onChange={(v) => setForm({ ...form, otpLength: v })} min={baseline?.otpLength ?? 4} max={ceilings?.otpLength} />
            <NumberField
              label={t('admin.verification.editor.otpTtlSeconds')}
              ceilingLabel={t('admin.verification.editor.ceiling', { value: String(ceilings?.otpTtlSeconds ?? '') })}
              baselineLabel={baseline ? t('admin.verification.editor.baselineCeiling', { value: String(baseline.otpTtlSeconds) }) : undefined}
              invalid={weakeningFields.has('otpTtlSeconds')} invalidMessage={t('admin.verification.editor.weakeningField')}
              value={form.otpTtlSeconds} onChange={(v) => setForm({ ...form, otpTtlSeconds: v })} min={30} max={baseline?.otpTtlSeconds ?? ceilings?.otpTtlSeconds} />
            <NumberField
              label={t('admin.verification.editor.maxVerificationAttempts')}
              ceilingLabel={t('admin.verification.editor.ceiling', { value: String(ceilings?.maxVerificationAttempts ?? '') })}
              baselineLabel={baseline ? t('admin.verification.editor.baselineCeiling', { value: String(baseline.maxVerificationAttempts) }) : undefined}
              invalid={weakeningFields.has('maxVerificationAttempts')} invalidMessage={t('admin.verification.editor.weakeningField')}
              value={form.maxVerificationAttempts} onChange={(v) => setForm({ ...form, maxVerificationAttempts: v })} min={1} max={baseline?.maxVerificationAttempts ?? ceilings?.maxVerificationAttempts} />
            <NumberField
              label={t('admin.verification.editor.resendCooldownSeconds')}
              ceilingLabel={t('admin.verification.editor.floor', { value: String(ceilings?.resendCooldownSecondsMin ?? '') })}
              baselineLabel={baseline ? t('admin.verification.editor.baselineFloor', { value: String(baseline.resendCooldownSeconds) }) : undefined}
              invalid={weakeningFields.has('resendCooldownSeconds')} invalidMessage={t('admin.verification.editor.weakeningField')}
              value={form.resendCooldownSeconds} onChange={(v) => setForm({ ...form, resendCooldownSeconds: v })} min={baseline?.resendCooldownSeconds ?? ceilings?.resendCooldownSecondsMin} />
            <NumberField
              label={t('admin.verification.editor.maxSendsPerWindow')}
              ceilingLabel={t('admin.verification.editor.ceiling', { value: String(ceilings?.maxSendsPerWindow ?? '') })}
              baselineLabel={baseline ? t('admin.verification.editor.baselineCeiling', { value: String(baseline.maxSendsPerWindow) }) : undefined}
              invalid={weakeningFields.has('maxSendsPerWindow')} invalidMessage={t('admin.verification.editor.weakeningField')}
              value={form.maxSendsPerWindow} onChange={(v) => setForm({ ...form, maxSendsPerWindow: v })} min={1} max={baseline?.maxSendsPerWindow ?? ceilings?.maxSendsPerWindow} />
            <NumberField
              label={t('admin.verification.editor.rateWindowSeconds')}
              ceilingLabel={t('admin.verification.editor.ceiling', { value: String(ceilings?.rateWindowSeconds ?? '') })}
              baselineLabel={baseline ? t('admin.verification.editor.baselineFloor', { value: String(baseline.rateWindowSeconds) }) : undefined}
              invalid={weakeningFields.has('rateWindowSeconds')} invalidMessage={t('admin.verification.editor.weakeningField')}
              value={form.rateWindowSeconds} onChange={(v) => setForm({ ...form, rateWindowSeconds: v })} min={baseline?.rateWindowSeconds ?? 60} max={ceilings?.rateWindowSeconds} />
            <NumberField
              label={t('admin.verification.editor.proofTtlSeconds')}
              ceilingLabel={t('admin.verification.editor.ceiling', { value: String(ceilings?.proofTtlSeconds ?? '') })}
              baselineLabel={baseline ? t('admin.verification.editor.baselineCeiling', { value: String(baseline.proofTtlSeconds) }) : undefined}
              invalid={weakeningFields.has('proofTtlSeconds')} invalidMessage={t('admin.verification.editor.weakeningField')}
              value={form.proofTtlSeconds} onChange={(v) => setForm({ ...form, proofTtlSeconds: v })} min={30} max={baseline?.proofTtlSeconds ?? ceilings?.proofTtlSeconds} />
          </div>

          <div className="rounded-lg border p-3 space-y-3">
            <div className="flex items-center justify-between">
              <Label htmlFor="global-rl">{t('admin.verification.editor.globalRateLimitEnabled')}</Label>
              <Switch id="global-rl" checked={form.globalRateLimitEnabled} onCheckedChange={(v) => setForm({
                ...form,
                globalRateLimitEnabled: v,
                // What the two fields show is what is saved, touched or not.
                globalRateLimitMaxPerWindow: form.globalRateLimitMaxPerWindow ?? 1,
                globalRateLimitWindowSeconds: form.globalRateLimitWindowSeconds ?? 60,
              })} />
            </div>
            {form.globalRateLimitEnabled && (
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <NumberField label={t('admin.verification.editor.globalRateLimitMaxPerWindow')}
                  ceilingLabel={t('admin.verification.editor.ceiling', { value: String(ceilings?.globalRateLimitMaxPerWindowMax ?? '') })}
                  value={form.globalRateLimitMaxPerWindow ?? 1}
                  onChange={(v) => setForm({ ...form, globalRateLimitMaxPerWindow: v })} min={1} max={ceilings?.globalRateLimitMaxPerWindowMax} />
                <NumberField label={t('admin.verification.editor.globalRateLimitWindowSeconds')}
                  ceilingLabel={t('admin.verification.editor.ceiling', { value: String(ceilings?.globalRateLimitWindowSecondsMax ?? '') })}
                  value={form.globalRateLimitWindowSeconds ?? 60} onChange={(v) => setForm({ ...form, globalRateLimitWindowSeconds: v })} min={60} max={ceilings?.globalRateLimitWindowSecondsMax} />
              </div>
            )}
          </div>

          <div className="space-y-1">
            <Label>{t('admin.verification.editor.defaultLocale')}</Label>
            <Select value={form.defaultLocale} onValueChange={(v) => setForm({ ...form, defaultLocale: v as Locale })}>
              <SelectTrigger className="w-40"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="en">English</SelectItem>
                <SelectItem value="fa">فارسی</SelectItem>
                <SelectItem value="tr">Türkçe</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>

        <DialogFooter className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-between">
          <Button variant="ghost" className="gap-1 text-destructive hover:text-destructive" onClick={() => setConfirmReset(true)}>
            <RotateCcw className="h-4 w-4" />{t('admin.verification.editor.reset')}
          </Button>
          <div className="flex gap-2 [&>button]:flex-1 sm:[&>button]:flex-none">
            <Button variant="outline" onClick={onClose}>{t('admin.verification.editor.cancel')}</Button>
            <Button onClick={handleSave} disabled={updateMutation.isPending || hasWeakening}>
              {updateMutation.isPending ? t('admin.verification.editor.saving') : t('admin.verification.editor.save')}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>

      <AlertDialog open={confirmReset} onOpenChange={setConfirmReset}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('admin.verification.editor.resetConfirmTitle', { purpose: t(`admin.verification.purposeNames.${purpose}` as TranslationKey) })}</AlertDialogTitle>
            <AlertDialogDescription>{t('admin.verification.editor.resetConfirmDescription')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('admin.verification.editor.cancel')}</AlertDialogCancel>
            <AlertDialogAction onClick={handleReset} disabled={resetMutation.isPending}>
              {t('admin.verification.editor.resetConfirmAction')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Dialog>
  );
}

function buildFormState(settings: PurposeOverview['settings'], _locale: Locale) {
  return {
    adminEnabled: settings.adminEnabled,
    otpLength: settings.otpLength,
    otpTtlSeconds: settings.otpTtlSeconds,
    maxVerificationAttempts: settings.maxVerificationAttempts,
    resendCooldownSeconds: settings.resendCooldownSeconds,
    maxSendsPerWindow: settings.maxSendsPerWindow,
    rateWindowSeconds: settings.rateWindowSeconds,
    proofTtlSeconds: settings.proofTtlSeconds,
    globalRateLimitEnabled: settings.globalRateLimitEnabled,
    globalRateLimitMaxPerWindow: settings.globalRateLimitMaxPerWindow,
    globalRateLimitWindowSeconds: settings.globalRateLimitWindowSeconds,
    defaultLocale: settings.defaultLocale,
  };
}

/**
 * Client-side mirror of server/services/verification/types.ts's
 * findPolicyWeakeningViolations — same seven fields, same directions. The
 * baseline VALUES always come from the API (PurposeOverview.baseline),
 * never hardcoded here, so this can never drift from what the RPC itself
 * enforces. This is a UX convenience only (disables Save, explains why
 * inline) — the server and database remain the authoritative enforcement,
 * proven independently in the PG integration suite.
 */
function computeWeakeningFields(form: ReturnType<typeof buildFormState>, baseline: PurposeBaseline): Set<string> {
  const violations = new Set<string>();
  if (form.otpLength < baseline.otpLength) violations.add('otpLength');
  if (form.otpTtlSeconds > baseline.otpTtlSeconds) violations.add('otpTtlSeconds');
  if (form.maxVerificationAttempts > baseline.maxVerificationAttempts) violations.add('maxVerificationAttempts');
  if (form.resendCooldownSeconds < baseline.resendCooldownSeconds) violations.add('resendCooldownSeconds');
  if (form.maxSendsPerWindow > baseline.maxSendsPerWindow) violations.add('maxSendsPerWindow');
  if (form.rateWindowSeconds < baseline.rateWindowSeconds) violations.add('rateWindowSeconds');
  if (form.proofTtlSeconds > baseline.proofTtlSeconds) violations.add('proofTtlSeconds');
  return violations;
}

function NumberField({
  label, ceilingLabel, baselineLabel, invalid, invalidMessage, value, onChange, min, max,
}: {
  label: string; ceilingLabel?: string; baselineLabel?: string; invalid?: boolean; invalidMessage?: string;
  value: number; onChange: (v: number) => void; min?: number; max?: number;
}) {
  const inputId = useId();
  return (
    <div className="space-y-1">
      <Label htmlFor={inputId}>{label}</Label>
      <Input
        id={inputId}
        type="number"
        value={value}
        min={min}
        max={max}
        aria-invalid={invalid || undefined}
        className={invalid ? 'border-destructive focus-visible:ring-destructive' : undefined}
        onChange={(e) => onChange(Number(e.target.value))}
      />
      {ceilingLabel && <p className="text-xs text-muted-foreground">{ceilingLabel}</p>}
      {baselineLabel && <p className="text-xs text-muted-foreground">{baselineLabel}</p>}
      {invalid && invalidMessage && <p className="text-xs text-destructive">{invalidMessage}</p>}
    </div>
  );
}
