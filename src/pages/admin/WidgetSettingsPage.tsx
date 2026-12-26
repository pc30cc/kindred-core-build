import { Link } from 'react-router-dom';
import { useWidgetPlatformSettings, useUpdateWidgetPlatformSettings, type PreChatPolicy, type WidgetPlatformSettings } from '@/hooks/useWidgetPlatformSettings';
import { useWidgetPlatformSettingsDraft } from '@/hooks/useWidgetPlatformSettingsDraft';
import { WidgetSaveStatus } from '@/components/app/widget/WidgetSaveStatus';
import { Card, CardContent } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Tabs, TabsContent } from '@/components/ui/tabs';
import { AdminPageHeader, AdminPanel, AdminTabsList, AdminTabsTrigger } from '@/components/admin/AdminUi';
import { Badge } from '@/components/ui/badge';
import { MessageSquare, Mail, Phone, Settings, Lock, Info, Rocket, Activity, Zap, Video, ArrowRight, Sparkles, LayoutTemplate, NotebookPen, Crown } from 'lucide-react';
import { toast } from '@/hooks/use-toast';
import { DeploymentUrlsSection } from '@/components/admin/widget/DeploymentUrlsSection';
import {
  RealtimeTransportSection,
  SecurityIsolationSection,
  FloodProtectionSection,
} from '@/components/admin/widget/HardeningSection';
import { AdvancedRoutingSection } from '@/components/admin/widget/AdvancedRoutingSection';
import { WidgetCatalogSection } from '@/components/admin/widget/WidgetCatalogSection';
import { VisitorLanguagesSection } from '@/components/admin/widget/VisitorLanguagesSection';
import { BrandBookingSection } from '@/components/admin/widget/BrandBookingSection';
import { useTranslation, type TranslationKey } from '@/i18n';

const PRECHAT_OPTIONS: PreChatPolicy[] = ['force_on', 'default_on', 'default_off', 'force_off'];

function PolicyBadge({ policy }: { policy: PreChatPolicy }) {
  const { t } = useTranslation();
  if (policy === 'force_on' || policy === 'force_off') {
    return <Badge variant="destructive" className="gap-1 text-xs"><Lock className="h-3 w-3" />{t('admin.widgetSettingsPage.locked')}</Badge>;
  }
  return <Badge variant="secondary" className="text-xs">{t('admin.widgetSettingsPage.overrideAllowed')}</Badge>;
}

import { PoweredBySection } from './widget-settings/PoweredBySection';

export default function AdminWidgetSettingsPage() {
  const { t, locale } = useTranslation();
  const { data: settings, isLoading, error, refetch, isFetching } = useWidgetPlatformSettings();
  const updateMut = useUpdateWidgetPlatformSettings();
  // Typed fields (the welcome text, the notes, the tuning numbers) save once
  // the typing stops, quietly: the status line says when they are stored.
  const draft = useWidgetPlatformSettingsDraft(settings, {
    onError: (e) => toast({ title: t('admin.widgetSettingsPage.error'), description: e.message, variant: 'destructive' }),
  });

  // Voice / video gates live in the dedicated Voice & Video Center to avoid
  // duplicated admin surfaces. See /admin/voice-video.

  if (isLoading) {
    return <div className="text-sm text-muted-foreground">{t('admin.widgetSettingsPage.loading')}</div>;
  }

  if (error || !settings || !draft.live) {
    return (
      <Card>
        <CardContent className="p-6 space-y-3">
          <p className="text-sm font-medium text-destructive">
            {t('admin.widgetSettingsPage.loadFailed')}
          </p>
          <p className="text-xs text-muted-foreground break-all whitespace-pre-wrap">
            {error instanceof Error
              ? error.message
              : t('admin.widgetSettingsPage.noSettingsRow')}
          </p>
          <p className="text-xs text-muted-foreground">
            {t('admin.widgetSettingsPage.selfHostBefore')} <code className="mx-1">/api/</code>
            {t('admin.widgetSettingsPage.selfHostAfter')}
          </p>

          <Button size="sm" variant="outline" onClick={() => refetch()} disabled={isFetching}>
            {isFetching ? t('admin.widgetSettingsPage.retrying') : t('admin.widgetSettingsPage.retry')}
          </Button>
        </CardContent>
      </Card>
    );
  }


  const live = draft.live;

  // A switch, a choice or a section's Save button: saved at once, and said so.
  const update = (patch: Partial<WidgetPlatformSettings>) => {
    updateMut.mutate(
      { id: settings.id, updates: patch },
      {
        onSuccess: () => toast({ title: t('admin.widgetSettingsPage.saved'), description: t('admin.widgetSettingsPage.savedDescription') }),
        onError: (e: Error) => toast({ title: t('admin.widgetSettingsPage.error'), description: e.message, variant: 'destructive' }),
      },
    );
  };

  return (
    <div className="max-w-6xl space-y-6">
      <AdminPageHeader
        icon={MessageSquare}
        title={t('admin.widgetSettingsPage.title')}
        description={t('admin.widgetSettingsPage.subtitle')}
        actions={<WidgetSaveStatus status={draft.status} errorMessage={draft.errorMessage} />}
      />

      <Tabs defaultValue="urls" className="space-y-4">
        <AdminTabsList>
          <AdminTabsTrigger value="urls"><Rocket className="h-4 w-4" />{t('admin.widgetSettingsPage.tabs.urls')}</AdminTabsTrigger>
          <AdminTabsTrigger value="templates"><LayoutTemplate className="h-4 w-4" />{t('widgetCatalog.admin.tab')}</AdminTabsTrigger>
          <AdminTabsTrigger value="prechat"><MessageSquare className="h-4 w-4" />{t('admin.widgetSettingsPage.tabs.prechat')}</AdminTabsTrigger>
          <AdminTabsTrigger value="features"><Settings className="h-4 w-4" />{t('admin.widgetSettingsPage.tabs.features')}</AdminTabsTrigger>
          <AdminTabsTrigger value="poweredby"><Sparkles className="h-4 w-4" />{t('admin.widgetSettingsPage.tabs.poweredBy')}</AdminTabsTrigger>
          <AdminTabsTrigger value="notes"><NotebookPen className="h-4 w-4" />{t('admin.widgetSettingsPage.tabs.notes')}</AdminTabsTrigger>
          <AdminTabsTrigger value="realtime"><Activity className="h-4 w-4" />{t('admin.widgetSettingsPage.tabs.realtime')}</AdminTabsTrigger>
          <AdminTabsTrigger value="security"><Lock className="h-4 w-4" />{t('admin.widgetSettingsPage.tabs.security')}</AdminTabsTrigger>
          <AdminTabsTrigger value="flood"><Zap className="h-4 w-4" />{t('admin.widgetSettingsPage.tabs.flood')}</AdminTabsTrigger>
          <AdminTabsTrigger value="routing"><Activity className="h-4 w-4" />{t('admin.widgetSettingsPage.tabs.routing')}</AdminTabsTrigger>
        </AdminTabsList>

        {/* Deployment URLs (single source of truth) */}
        <TabsContent value="urls">
          <DeploymentUrlsSection
            settings={settings}
            onSave={update}
            saving={updateMut.isPending}
          />
        </TabsContent>

        {/* Chat widget templates: the catalog workspaces pick from, the
            languages visitors read the widgets in, and the brand's booking
            link (each loads its own data) */}
        <TabsContent value="templates" className="space-y-6">
          <WidgetCatalogSection poweredByBrand={settings.powered_by_brand_text} />
          <VisitorLanguagesSection />
          <BrandBookingSection />
        </TabsContent>

        {/* Platform-owned powered-by footer */}
        <TabsContent value="poweredby">
          <PoweredBySection settings={settings} onSave={update} saving={updateMut.isPending} />
        </TabsContent>

        {/* Pre-chat */}
        <TabsContent value="prechat">
          <AdminPanel icon={MessageSquare} title={t('admin.widgetSettingsPage.prechat.title')} description={t('admin.widgetSettingsPage.prechat.description')}>
            <div className="space-y-4">
              <div className="space-y-2 rounded-xl border bg-muted/20 p-3 sm:p-4">
                <div className="flex items-center gap-2">
                  <MessageSquare className="h-4 w-4 text-primary" />
                  <Label className="text-sm font-medium">{t('admin.widgetSettingsPage.prechat.welcome')}</Label>
                </div>
                <p className="text-xs text-muted-foreground">
                  {t('admin.widgetSettingsPage.prechat.welcomeHint')}
                </p>
                <Textarea
                  rows={2}
                  value={live.default_welcome_message || ''}
                  maxLength={2000}
                  onChange={(e) => draft.setFields({ default_welcome_message: e.target.value })}
                  placeholder={t('admin.widgetSettingsPage.prechat.welcomePlaceholder')}
                  className="resize-none"
                />
              </div>

              <div className="grid gap-3 lg:grid-cols-3">
              {[
                { key: 'prechat_name_policy', labelKey: 'name', icon: MessageSquare },
                { key: 'prechat_email_policy', labelKey: 'email', icon: Mail },
                { key: 'prechat_phone_policy', labelKey: 'phone', icon: Phone },
              ].map((field) => {
                const value = settings[field.key as keyof typeof settings] as PreChatPolicy;
                return (
                  <div key={field.key} className="min-w-0 space-y-3 rounded-xl border p-3 sm:p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <field.icon className="h-4 w-4 text-primary" />
                        <Label className="text-sm font-medium">{t(`admin.widgetSettingsPage.prechat.fields.${field.labelKey}` as TranslationKey)}</Label>
                      </div>
                      <PolicyBadge policy={value} />
                    </div>
                    <Select value={value} onValueChange={(v) => update({ [field.key]: v } as Partial<WidgetPlatformSettings>)}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>
                        {PRECHAT_OPTIONS.map((opt) => (
                          <SelectItem key={opt} value={opt}>
                            <div className="flex flex-col">
                              <span className="text-sm">{t(`admin.widgetSettingsPage.prechat.options.${opt}.label` as TranslationKey)}</span>
                              <span className="text-xs text-muted-foreground">{t(`admin.widgetSettingsPage.prechat.options.${opt}.description` as TranslationKey)}</span>
                            </div>
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                );
              })}
              </div>
            </div>
          </AdminPanel>
        </TabsContent>

        {/* Feature locks */}
        <TabsContent value="features">
          <AdminPanel icon={Settings} title={t('admin.widgetSettingsPage.features.title')} description={t('admin.widgetSettingsPage.features.description')}>
            <div className="grid gap-3 md:grid-cols-2">
              {/* No platform locks here: chat, the knowledge base and visitor
                  tracking are plan capabilities (Plans) under each
                  workspace's own switches (Widget → Behavior). The old
                  "Always enabled / Always disabled" locks were stored and
                  read by nothing. */}
              <div className="flex items-start gap-3 rounded-xl border bg-muted/20 p-4" data-features-plans>
                <Crown className="h-4 w-4 text-primary mt-0.5 shrink-0" />
                <div className="flex-1 text-xs">
                  <div className="text-sm font-medium text-foreground">{t('admin.widgetSettingsPage.features.plansTitle')}</div>
                  <p className="text-muted-foreground mt-1">{t('admin.widgetSettingsPage.features.plansHint')}</p>
                  <Link to="/admin/plans" className="inline-flex items-center gap-1 mt-2 text-primary hover:underline">
                    {t('admin.widgetSettingsPage.features.openPlans')} <ArrowRight className="h-3 w-3 rtl:rotate-180" />
                  </Link>
                </div>
              </div>

          {/* Voice / Video gates moved to the Voice & Video Center to avoid duplicated admin surfaces. */}
          <div className="flex items-start gap-3 rounded-xl border bg-muted/20 p-4">
            <Video className="h-4 w-4 text-primary mt-0.5 shrink-0" />
            <div className="flex-1 text-xs">
              <div className="text-sm font-medium text-foreground">{t('admin.widgetSettingsPage.features.voiceVideo')}</div>
              <p className="text-muted-foreground mt-1">
                {t('admin.widgetSettingsPage.features.voiceVideoHint')}
              </p>
              <Link to="/admin/voice-video" className="inline-flex items-center gap-1 mt-2 text-primary hover:underline">
                {t('admin.widgetSettingsPage.features.openVoiceVideo')} <ArrowRight className="h-3 w-3 rtl:rotate-180" />
              </Link>
            </div>
          </div>
            </div>
          </AdminPanel>
        </TabsContent>

        {/* Administrator notes. The domain policy and message limits that
            used to share these tabs were stored and read by nothing: a
            widget's sites are its own Widget → Domains list under the plan,
            and a visitor message is at most 5000 characters, 15 a minute. */}
        <TabsContent value="notes">
          <AdminPanel icon={NotebookPen} title={t('admin.widgetSettingsPage.notes.title')} description={t('admin.widgetSettingsPage.notes.description')}>
            <div className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="widget-admin-notes" className="text-sm font-medium">{t('admin.widgetSettingsPage.notes.adminNotes')}</Label>
                <Textarea
                  id="widget-admin-notes"
                  rows={4}
                  maxLength={10000}
                  value={live.admin_notes || ''}
                  onChange={(e) => draft.setFields({ admin_notes: e.target.value })}
                  placeholder={t('admin.widgetSettingsPage.notes.adminNotesPlaceholder')}
                />
              </div>

              <div className="flex items-start gap-2 rounded-lg bg-muted/40 p-3 text-xs text-muted-foreground">
                <Info className="h-4 w-4 mt-0.5 shrink-0" />
                <p>
                  {t('admin.widgetSettingsPage.notes.lastUpdated', {
                    date: new Date(settings.updated_at).toLocaleString(locale === 'fa' ? 'fa-IR' : locale === 'tr' ? 'tr-TR' : 'en-US'),
                  })}
                </p>
              </div>
            </div>
          </AdminPanel>
        </TabsContent>

        {/* Phase 1 hardening — Realtime / Transport */}
        <TabsContent value="realtime">
          <RealtimeTransportSection settings={live} onSave={update} onDraft={draft.setFields} />
        </TabsContent>

        {/* Phase 1 hardening — Security / Isolation (read-only diagnostics) */}
        <TabsContent value="security">
          <SecurityIsolationSection />
        </TabsContent>

        {/* Phase 1 hardening — Flood / Abuse Protection */}
        <TabsContent value="flood">
          <FloodProtectionSection settings={live} onSave={update} onDraft={draft.setFields} />
        </TabsContent>

        {/* Global Advanced Routing — platform-wide owner-fallback / general-pool policy. */}
        <TabsContent value="routing">
          <AdvancedRoutingSection />
        </TabsContent>
      </Tabs>
    </div>
  );
}
