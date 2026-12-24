import React, { useState, useEffect, useRef } from 'react';
import EmailTemplatesTab from '@/components/admin/EmailTemplatesTab';
import { SettingsUnread } from '@/features/providers/SettingsUnread';
import { BrandAssetUploads } from '@/components/admin/BrandAssetUploads';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent } from '@/components/ui/tabs';
import { Separator } from '@/components/ui/separator';
import { Badge } from '@/components/ui/badge';
import { Textarea } from '@/components/ui/textarea';
import { Switch } from '@/components/ui/switch';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger, DialogFooter,
} from '@/components/ui/dialog';
import { toast } from '@/hooks/use-toast';
import { Loader2, Palette, Type, Link2, Save, Eye, Mail, Trash2, Settings2, Smartphone, Info } from 'lucide-react';
import { AdminPageHeader, AdminPanel, AdminTabsList, AdminTabsTrigger } from '@/components/admin/AdminUi';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { adminFetch } from '@/hooks/useAdmin';
import {
  usePlatformBranding,
  useUpdatePlatformBranding,
  usePlatformBrandingLocalized,
  useUpsertPlatformBrandingLocalized,
  usePlatformDomains,
  useUpdatePlatformDomains,
  type PlatformBranding,
  type PlatformBrandingLocalized,
  type PlatformDomains,
} from '@/hooks/usePlatformBranding';
import { useI18n, useTranslation } from '@/i18n';
import { useInternationalMode } from '@/lib/internationalMode';
import { UI_ACCENT_SWATCH, UI_FONT_SIZE_PX, type UiAccent, type UiFontSize } from '@/lib/ui-preferences';

/**
 * What the three admin endpoints on this page answer with. These were `any`
 * at every call site, which is also why `(settings as any).region_mode` had to
 * be written four times. Declaring the rows once turns each of those into an
 * ordinary property read.
 *
 * Only the fields this page actually uses are listed — the endpoints return
 * whole rows, and an index signature keeps that honest without pretending to
 * enumerate columns this screen never touches.
 */
interface PlatformSettingsRow {
  region_mode?: string | null;
  maintenance_mode?: boolean | null;
  maintenance_message?: string | null;
  locale_billing_providers?: Record<string, string> | null;
  [key: string]: unknown;
}

/**
 * A first read that failed: what is stored is not known, so its form is not
 * drawn (a save would put the form's own defaults in its place). `null` is an
 * answer, no row yet, and a failed re-read keeps what is on screen.
 */
const isUnread = (stored: unknown, failed: boolean) => failed && stored === undefined;

// ── Reusable field row ──
function FieldRow({
  label, desc, value, onChange, type = 'text', placeholder,
}: {
  label: string; desc?: string; value: string; onChange: (v: string) => void; type?: string; placeholder?: string;
}) {
  return (
    <div className="grid gap-1.5">
      <Label className="text-sm font-medium text-foreground">{label}</Label>
      {desc && <p className="text-xs text-muted-foreground">{desc}</p>}
      <div className="flex gap-2">
        {type === 'color' ? (
          <>
            <Input type="color" value={value || '#3B82F6'} onChange={(e) => onChange(e.target.value)} className="w-12 h-10 p-1 shrink-0" />
            <Input value={value} onChange={(e) => onChange(e.target.value)} placeholder="#3B82F6" className="font-mono" />
          </>
        ) : (
          <Input type={type} value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} />
        )}
      </div>
    </div>
  );
}

// ── Visual Identity Section ──
function VisualIdentitySection() {
  const { t } = useTranslation();
  const { data: branding, isLoading, isError, refetch } = usePlatformBranding();
  const update = useUpdatePlatformBranding();
  const [form, setForm] = useState<Partial<PlatformBranding>>({});
  const [dirty, setDirty] = useState(false);

  // A refetch never overwrites edits not saved yet.
  useEffect(() => { if (branding && !dirty) setForm(branding); }, [branding, dirty]);

  const set = (key: keyof PlatformBranding, val: string | boolean) => { setForm((p) => ({ ...p, [key]: val })); setDirty(true); };

  const handleSave = () => {
    // The old URL fields are not edited here any more (only cleared, below):
    // a save never writes them back. The interface defaults are the next
    // tab's to save.
    const {
      id, created_at, updated_at, logo_url, favicon_url, pwa_icon_url,
      default_ui_font_size, default_ui_accent, default_ui_chroma, default_ui_skin, ...rest
    } = form as Partial<PlatformBranding> & Partial<Record<`default_ui_${'font_size' | 'accent' | 'chroma' | 'skin'}`, string>>;
    update.mutate(rest, {
      onSuccess: () => { toast({ title: t('admin.brandingPage.identity.saved') }); setDirty(false); },
      onError: (e) => toast({ title: t('admin.brandingPage.common.error'), description: e.message, variant: 'destructive' }),
    });
  };

  // An address typed before uploads existed still stands in for the kit's
  // icon wherever nothing is uploaded, in the Iranian edition; the
  // International edition never reads one (its kit or upload always wins).
  // Shown, in either, so it can be cleared, and saying which.
  const international = useInternationalMode();
  const legacy = ([
    ['logo_url', 'admin.brandingPage.identity.legacyLogoUrl'],
    ['favicon_url', 'admin.brandingPage.identity.legacyFaviconUrl'],
    ['pwa_icon_url', 'admin.brandingPage.identity.legacyPwaIconUrl'],
  ] as const).filter(([field]) => (branding?.[field] ?? '').trim());
  const clearLegacy = (field: 'logo_url' | 'favicon_url' | 'pwa_icon_url') => {
    update.mutate({ [field]: null }, {
      onSuccess: () => toast({ title: t('admin.brandingPage.identity.legacyCleared') }),
      onError: (e) => toast({ title: t('admin.brandingPage.common.error'), description: e.message, variant: 'destructive' }),
    });
  };

  if (isLoading) return <LoadingCard />;
  if (isUnread(branding, isError)) return <SettingsUnread failed onRetry={() => void refetch()} />;

  return (
    <AdminPanel
      icon={Palette}
      tone="info"
      title={t('admin.brandingPage.identity.title')}
      description={t('admin.brandingPage.identity.description')}
      action=<Button size="sm" onClick={handleSave} disabled={!dirty || update.isPending}>
            {update.isPending ? <Loader2 className="h-4 w-4 animate-spin me-1" /> : <Save className="h-4 w-4 me-1" />}{t('admin.brandingPage.common.save')}
          </Button>
    >
    <div className="space-y-5">
        {/* The logo and symbol: uploads, saved on their own (each control
            saves at once); the favicon and the app icons are made from the
            symbol. The old URL fields are gone from here, their columns
            kept. */}
        <BrandAssetUploads background={form.pwa_background_color} />
        {legacy.length > 0 && (
          <div className="space-y-2 rounded-lg border border-border p-3" data-legacy-brand-urls>
            <p className="text-sm font-medium text-foreground">{t('admin.brandingPage.identity.legacyTitle')}</p>
            <p className="text-xs text-muted-foreground">{t(international ? 'admin.brandingPage.identity.legacyHintUnused' : 'admin.brandingPage.identity.legacyHint')}</p>
            {legacy.map(([field, label]) => (
              <div key={field} className="flex flex-wrap items-center gap-2" data-legacy-brand-url={field}>
                <div className="min-w-0 flex-1">
                  <p className="text-xs text-muted-foreground">{t(label)}</p>
                  <p className="truncate font-mono text-xs text-foreground" dir="ltr">{branding?.[field]}</p>
                </div>
                <Button size="sm" variant="ghost" disabled={update.isPending} onClick={() => clearLegacy(field)}>
                  <Trash2 className="h-4 w-4 me-1" />{t('admin.brandingPage.identity.legacyClear')}
                </Button>
              </div>
            ))}
          </div>
        )}

        <Separator />
        <div className="grid gap-5 md:grid-cols-2">
          <FieldRow label={t('admin.brandingPage.identity.primaryColor')} type="color" value={form.primary_color ?? '#3B82F6'} onChange={(v) => set('primary_color', v)} />
          <FieldRow label={t('admin.brandingPage.identity.secondaryColor')} type="color" value={form.secondary_color ?? '#6366F1'} onChange={(v) => set('secondary_color', v)} />
        </div>

        <Separator />
        <div className="space-y-4">
          <div className="flex items-center gap-2"><Smartphone className="h-4 w-4 text-primary" /><p className="text-sm font-semibold text-foreground">{t('admin.brandingPage.identity.pwaSectionTitle')}</p></div>
          <p className="text-xs text-muted-foreground -mt-2">{t('admin.brandingPage.identity.pwaSectionDesc')}</p>
          <div className="flex items-center justify-between rounded-lg border border-border p-3">
            <div>
              <p className="text-sm font-medium text-foreground">{t('admin.brandingPage.identity.pwaEnabled')}</p>
              <p className="text-xs text-muted-foreground">{t('admin.brandingPage.identity.pwaEnabledDesc')}</p>
            </div>
            <Switch checked={form.pwa_enabled !== false} onCheckedChange={(v) => set('pwa_enabled', v)} />
          </div>
          <div className="grid gap-5 md:grid-cols-2">
            <FieldRow label={t('admin.brandingPage.identity.pwaShortName')} desc={t('admin.brandingPage.identity.pwaShortNameHint')} value={form.pwa_short_name ?? ''} onChange={(v) => set('pwa_short_name', v)} placeholder={t('admin.brandingPage.identity.pwaShortNamePlaceholder')} />
            <FieldRow label={t('admin.brandingPage.identity.pwaBackgroundColor')} type="color" value={form.pwa_background_color ?? '#ffffff'} onChange={(v) => set('pwa_background_color', v)} />
          </div>
        </div>

        {form.primary_color && (
          <>
            <Separator />
            <div className="rounded-lg border border-border p-4">
              <p className="text-xs text-muted-foreground mb-3 flex items-center gap-1"><Eye className="h-3 w-3" /> {t('admin.brandingPage.identity.preview')}</p>
              <div className="flex items-center gap-3">
                <div className="flex gap-2">
                  <div className="w-8 h-8 rounded-md border border-border" style={{ backgroundColor: form.primary_color ?? '#3B82F6' }} title={t('admin.brandingPage.identity.primaryColor')} />
                  <div className="w-8 h-8 rounded-md border border-border" style={{ backgroundColor: form.secondary_color ?? '#6366F1' }} title={t('admin.brandingPage.identity.secondaryColor')} />
                </div>
              </div>
            </div>
          </>
        )}
      </div>
    </AdminPanel>
  );
}

// ── Platform default UI preferences (font size / accent / chroma / skin) ──
function UiDefaultsSection() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const { data: branding, isLoading, isError, refetch } = usePlatformBranding();
  const update = useUpdatePlatformBranding();
  const [form, setForm] = useState<Record<string, string>>({});
  const [dirty, setDirty] = useState(false);

  // A refetch never overwrites edits not saved yet.
  useEffect(() => {
    if (!branding || dirty) return;
    const row = branding as unknown as Record<string, string | null>;
    setForm({
      default_ui_font_size: row.default_ui_font_size || 'md',
      default_ui_accent: row.default_ui_accent || 'blue',
      default_ui_chroma: row.default_ui_chroma || 'color',
      default_ui_skin: row.default_ui_skin || 'cloud',
    });
  }, [branding, dirty]);

  const set = (key: string, val: string) => { setForm((p) => ({ ...p, [key]: val })); setDirty(true); };

  const handleSave = () => {
    update.mutate(form, {
      onSuccess: () => {
        toast({ title: t('admin.brandingPage.uiDefaults.saved') });
        setDirty(false);
        qc.invalidateQueries({ queryKey: ['platform_ui_defaults'] });
      },
      onError: (e: Error) => toast({ title: t('admin.brandingPage.common.error'), description: e.message, variant: 'destructive' }),
    });
  };

  if (isLoading) return <LoadingCard />;
  if (isUnread(branding, isError)) return <SettingsUnread failed onRetry={() => void refetch()} />;

  const fontSizes: UiFontSize[] = ['xs', 'sm', 'md', 'lg', 'xl'];

  return (
    <AdminPanel
      icon={Type}
      tone="violet"
      title={t('admin.brandingPage.uiDefaults.title')}
      description={t('admin.brandingPage.uiDefaults.description')}
      action=<Button size="sm" onClick={handleSave} disabled={!dirty || update.isPending}>
            {update.isPending ? <Loader2 className="h-4 w-4 animate-spin me-1" /> : <Save className="h-4 w-4 me-1" />}{t('admin.brandingPage.common.save')}
          </Button>
    >
    <div className="space-y-6">
        {/* Font size */}
        <div className="space-y-2">
          <Label className="text-sm font-medium text-foreground">{t('interface.fontSize')}</Label>
          <div className="flex flex-wrap gap-2">
            {fontSizes.map((size) => (
              <button
                key={size}
                type="button"
                onClick={() => set('default_ui_font_size', size)}
                className={`rounded-xl border px-4 py-2 transition-all ${
                  form.default_ui_font_size === size
                    ? 'border-primary bg-primary/10 text-primary'
                    : 'border-border bg-background text-muted-foreground hover:border-primary/40'
                }`}
                style={{ fontSize: `${UI_FONT_SIZE_PX[size]}px` }}
              >
                {t(`interface.fontSize_${size}`)}
              </button>
            ))}
          </div>
        </div>

        {/* Accent */}
        <div className="space-y-2">
          <Label className="text-sm font-medium text-foreground">{t('interface.accent')}</Label>
          <div className="flex flex-wrap gap-2">
            {(Object.keys(UI_ACCENT_SWATCH) as UiAccent[]).map((accent) => (
              <button
                key={accent}
                type="button"
                aria-label={t(`interface.accent_${accent}`)}
                onClick={() => set('default_ui_accent', accent)}
                className={`h-9 w-9 rounded-full border-2 transition-transform ${
                  form.default_ui_accent === accent ? 'border-foreground scale-110' : 'border-transparent hover:scale-105'
                }`}
                style={{ backgroundColor: UI_ACCENT_SWATCH[accent] }}
              />
            ))}
          </div>
        </div>

        <div className="grid gap-5 md:grid-cols-2">
          <div className="grid gap-1.5">
            <Label className="text-sm font-medium text-foreground">{t('interface.chroma')}</Label>
            <Select value={form.default_ui_chroma ?? 'color'} onValueChange={(v) => set('default_ui_chroma', v)}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="color">{t('interface.chroma_color')}</SelectItem>
                <SelectItem value="mono">{t('interface.chroma_mono')}</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-1.5">
            <Label className="text-sm font-medium text-foreground">{t('interface.skin')}</Label>
            <Select value={form.default_ui_skin ?? 'cloud'} onValueChange={(v) => set('default_ui_skin', v)}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="cloud">{t('interface.skin_cloud')}</SelectItem>
                <SelectItem value="linen">{t('interface.skin_linen')}</SelectItem>
                <SelectItem value="graphite">{t('interface.skin_graphite')}</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>

        <p className="text-xs text-muted-foreground">{t('admin.brandingPage.uiDefaults.note')}</p>
      </div>
    </AdminPanel>
  );
}

// ── Settings Section (was Localized Text) ──
const ALL_LOCALES = [
  { code: 'en', labelKey: 'en', flag: '🇺🇸' },
  { code: 'fa', labelKey: 'fa', flag: '🇮🇷' },
  { code: 'tr', labelKey: 'tr', flag: '🇹🇷' },
  { code: 'ar', labelKey: 'ar', flag: '🇸🇦' },
  { code: 'de', labelKey: 'de', flag: '🇩🇪' },
  { code: 'fr', labelKey: 'fr', flag: '🇫🇷' },
  { code: 'es', labelKey: 'es', flag: '🇪🇸' },
  { code: 'ru', labelKey: 'ru', flag: '🇷🇺' },
  { code: 'zh', labelKey: 'zh', flag: '🇨🇳' },
  { code: 'ja', labelKey: 'ja', flag: '🇯🇵' },
  { code: 'ko', labelKey: 'ko', flag: '🇰🇷' },
  { code: 'pt', labelKey: 'pt', flag: '🇧🇷' },
  { code: 'it', labelKey: 'it', flag: '🇮🇹' },
  { code: 'nl', labelKey: 'nl', flag: '🇳🇱' },
  { code: 'hi', labelKey: 'hi', flag: '🇮🇳' },
  { code: 'ku', labelKey: 'ku', flag: '🏳️' },
];

const BILLING_PROVIDERS = [
  { value: 'none', label: '' },
  { value: 'stripe', label: 'Stripe' },
  { value: 'paypal', label: 'PayPal' },
  { value: 'paddle', label: 'Paddle' },
  { value: 'paddle_sandbox', label: 'Paddle — Sandbox (test)' },
  { value: 'internal_test', label: 'Internal Test Gateway (Simulator)' },
  { value: 'zarinpal', label: 'ZarinPal' },
  { value: 'zarinpal_test', label: 'ZarinPal-Test (Sandbox)' },
  { value: 'iranpardakht_sandbox', label: 'IranPardakht-Sandbox' },
  { value: 'payping', label: 'PayPing' },
  { value: 'nextpay', label: 'NextPay' },
  { value: 'idpay', label: 'IDPay' },
  { value: 'idpay_test', label: 'IDPay-Test (Sandbox)' },
  { value: 'sep', label: 'SEP (Saman)' },
  { value: 'zibal', label: 'Zibal' },
  { value: 'iyzico', label: 'iyzico' },
  { value: 'paytr', label: 'PayTR' },
  { value: 'craftgate', label: 'Craftgate' },
  { value: 'sipay', label: 'Sipay' },
  { value: 'paratika', label: 'Paratika' },
  { value: 'lemonsqueezy', label: 'Lemon Squeezy' },
];

const LOCALIZED_FIELDS: { key: keyof PlatformBrandingLocalized; hasDescription?: boolean }[] = [
  { key: 'platform_name', hasDescription: true },
  { key: 'meta_title', hasDescription: true },
  { key: 'meta_description', hasDescription: true },
  { key: 'social_share_title', hasDescription: true },
  { key: 'social_share_description' },
  { key: 'browser_title_format', hasDescription: true },
  { key: 'public_site_title' },
  { key: 'legal_company_display_name', hasDescription: true },
  { key: 'footer_company_text', hasDescription: true },
];
// Not here, though their columns stay: "Widget display name", "Knowledge
// base title" and "Support label" (widget_display_name, knowledge_base_title,
// support_label). Nothing drew them: the chat widget's header shows the
// workspace's own name (Widget → Appearance), the knowledge base its own
// title. The save no longer accepts them (server/routes/adminManagement.ts).

import { Globe, Wrench, CreditCard, Languages, Flag } from 'lucide-react';
import { REGION_MODES, REGION_LOCALES, REGION_CURRENCY, isRegionMode, setCachedRegionMode, type RegionMode } from '@/lib/region';
import { isProviderAllowedInEdition, resolveEdition } from '../../../shared/edition';
import { PANEL_LOCALES, isPanelLocale, panelLanguagesFor } from '../../../shared/panelLanguages';
import { PLATFORM_PUBLIC_CONFIG_QUERY_KEY } from '@/lib/platformPublicConfig';
import { TimeZoneSelect } from '@/components/common/TimeZoneSelect';
import type { PlatformRegionSettings } from '@/hooks/usePlatformRegion';

const REGION_META: Record<RegionMode, { flag: string; languages: string }> = {
  multi: {
    flag: '🌍',
    languages: 'English · فارسی · Türkçe',
  },
  iran: {
    flag: '🇮🇷',
    languages: 'فارسی',
  },
  turkey: {
    flag: '🇹🇷',
    languages: 'Türkçe',
  },
  global: {
    flag: '🇺🇸',
    languages: 'English',
  },
};

function SettingsSection() {
  const { t } = useTranslation();
  const { locale: uiLocale, setLocale } = useI18n();
  const { data: rows, isLoading: brandingLoading, isError: brandingFailed, refetch: refetchBranding } = usePlatformBrandingLocalized();
  const { data: settings, isLoading: settingsLoading, isError: settingsFailed, refetch: refetchSettings } = useQuery({
    queryKey: ['platform_settings'],
    queryFn: async () => {
      const body = await adminFetch<{ settings: PlatformSettingsRow }>('/api/admin/management/platform-settings');
      return body.settings;
    },
  });
  const upsert = useUpsertPlatformBrandingLocalized();
  const qc = useQueryClient();

  const [activeLocale, setActiveLocale] = useState('en');
  const [forms, setForms] = useState<Record<string, Partial<PlatformBrandingLocalized>>>({});
  const [dirtyLocales, setDirtyLocales] = useState<Set<string>>(new Set());
  const [settingsTab, setSettingsTab] = useSessionTab('branding-settings-tab', 'general');

  // Settings form state
  const [defaultLocale, setDefaultLocale] = useState('en');
  const [activeLocales, setActiveLocales] = useState<string[]>(['en']);
  // A language the default-language list turned on (Iran), so picking
  // another default before saving turns it off again.
  const [autoAdded, setAutoAdded] = useState<string | null>(null);
  const [timezone, setTimezone] = useState('UTC');
  const [siteMode, setSiteMode] = useState('multi_language');
  const [regionMode, setRegionMode] = useState<RegionMode>('multi');
  const [maintenanceMode, setMaintenanceMode] = useState(false);
  const [maintenanceMessage, setMaintenanceMessage] = useState('');
  const [localeBillingProviders, setLocaleBillingProviders] = useState<Record<string, string>>({});
  // Signup verification (method/gate) now lives in Super Admin →
  // Verification & OTP (SignupDeliveryCard) — never written from here, so
  // saving general settings can't overwrite it with a stale value.
  const [settingsDirty, setSettingsDirty] = useState(false);
  // What is being edited, for the reads below: they fill the form only where
  // nothing waits to be saved.
  const editing = useRef({ settings: settingsDirty, forms, locales: dirtyLocales });
  editing.current = { settings: settingsDirty, forms, locales: dirtyLocales };

  useEffect(() => {
    if (settings && !editing.current.settings) {
      // None stored reads as the panel does: Iran Persian, Multi all three.
      const storedActive: string[] = Array.isArray(settings.active_locales) && settings.active_locales.length
        ? (settings.active_locales as string[])
        : panelLanguagesFor({ region_mode: settings.region_mode }).locales;
      const storedDefault = settings.default_locale;
      // A stored default the dashboard cannot open in (a legacy 'ar', a
      // tagged 'fa-IR', one no longer active) is shown as the one it does
      // open in (shared/panelLanguages.ts), so the Select is never blank and
      // the Default badge sits on the language people actually see.
      setDefaultLocale(
        isPanelLocale(storedDefault) && storedActive.includes(storedDefault)
          ? storedDefault
          : panelLanguagesFor(settings).defaultLocale,
      );
      setActiveLocales(storedActive);
      setAutoAdded(null);
      setTimezone((settings.timezone as string) || 'UTC');
      setSiteMode((settings.site_mode as string) || 'multi_language');
      setRegionMode(isRegionMode(settings.region_mode) ? (settings.region_mode as RegionMode) : 'multi');
      setMaintenanceMode(settings.maintenance_mode ?? false);
      setMaintenanceMessage(settings.maintenance_message ?? '');
      setLocaleBillingProviders(settings.locale_billing_providers ?? {});
    }
  }, [settings]);

  useEffect(() => {
    if (rows) {
      const map: Record<string, Partial<PlatformBrandingLocalized>> = {};
      rows.forEach((r) => (map[r.locale] = r));
      // Saving one language re-reads them all: the others keep their edits.
      setForms((p) => {
        for (const locale of editing.current.locales) if (p[locale]) map[locale] = p[locale];
        return map;
      });
    }
  }, [rows]);

  const setField = (locale: string, key: string, val: string) => {
    setForms((p) => ({ ...p, [locale]: { ...p[locale], [key]: val, locale } }));
    setDirtyLocales((p) => new Set(p).add(locale));
  };

  const handleSaveBranding = (locale: string) => {
    const row = forms[locale];
    if (!row) return;
    const { id, created_at, updated_at, ...rest } = row;
    upsert.mutate({ ...rest, locale }, {
      onSuccess: (saved) => {
        toast({ title: t('admin.brandingPage.settings.localized.saved', { locale: locale.toUpperCase() }) });
        // Text typed while it was being saved still waits for its own save.
        if (editing.current.forms[locale] !== row) return;
        if (saved) setForms((p) => ({ ...p, [locale]: saved }));
        setDirtyLocales((p) => { const n = new Set(p); n.delete(locale); return n; });
      },
      onError: (e) => toast({ title: t('admin.brandingPage.common.error'), description: e.message, variant: 'destructive' }),
    });
  };

  // The edition follows the region chosen here: outside `iran` (the
  // International edition) no Iranian gateway can be picked for any language,
  // Persian included, and a stored one is dropped on the next save.
  const edition = resolveEdition(regionMode);
  const billingProviders = BILLING_PROVIDERS.filter(
    (p) => p.value === 'none' || isProviderAllowedInEdition(p.value, edition),
  );
  const shownBillingProvider = (code: string) => {
    const v = localeBillingProviders[code];
    return v && isProviderAllowedInEdition(v, edition) ? v : 'none';
  };

  const handleSaveSettings = async () => {
    const payload = {
      default_locale: defaultLocale,
      active_locales: activeLocales,
      timezone,
      site_mode: siteMode,
      region_mode: regionMode,
      region_currency: REGION_CURRENCY[regionMode],
      maintenance_mode: maintenanceMode,
      maintenance_message: maintenanceMessage || null,
      locale_billing_providers:
        edition === 'iran'
          ? localeBillingProviders
          : Object.fromEntries(
              Object.entries(localeBillingProviders).filter(([, v]) => isProviderAllowedInEdition(v, edition)),
            ),
    };

    try {
      await adminFetch('/api/admin/management/platform-settings', {
        method: 'PUT',
        body: JSON.stringify(payload),
      });
    } catch (e) {
      toast({ title: t('admin.brandingPage.common.error'), description: e instanceof Error ? e.message : t('admin.brandingPage.common.saveFailed'), variant: 'destructive' });
      return;
    }
    // A new default language shows at once here too: the Super Admin's own
    // earlier pick is forgotten (the page stays as it is), and once the new
    // settings are read the panel guard moves this dashboard to the default,
    // as it does for everyone who has not picked a language in a switcher
    // (src/hooks/usePlatformRegion.ts usePanelLanguages). Switching here
    // before the read would be undone by the guard's old settings.
    const before = settings ? panelLanguagesFor(settings) : null;
    const after = panelLanguagesFor({
      region_mode: regionMode,
      active_locales: activeLocales,
      default_locale: defaultLocale,
      site_mode: siteMode,
    });
    const defaultChanged = after.defaultLocale !== before?.defaultLocale;
    // The save succeeded, so these are the platform's settings now: the guard
    // reads them at once (a failed re-read keeps them, never the old ones).
    qc.setQueryData<PlatformRegionSettings>(['platform_region_settings'], {
      mode: regionMode,
      activeLocales,
      defaultLocale,
      siteMode,
    });
    if (defaultChanged) setLocale(uiLocale, { remember: false });
    setCachedRegionMode(regionMode);
    setAutoAdded(null);
    setSettingsDirty(false);
    const language = t(`admin.brandingPage.languages.${after.defaultLocale}` as never);
    toast({
      title: t('admin.brandingPage.settings.saved'),
      description: defaultChanged
        ? t(after.switcher ? 'admin.brandingPage.settings.general.defaultApplied' : 'admin.brandingPage.settings.general.defaultAppliedAll', { language })
        : undefined,
    });
    qc.invalidateQueries({ queryKey: ['platform_settings'] });
    // The public config feeds the next first paint's language (src/lib/edition.ts).
    qc.invalidateQueries({ queryKey: PLATFORM_PUBLIC_CONFIG_QUERY_KEY });
    await qc.invalidateQueries({ queryKey: ['platform_region_settings'] });
  };

  const toggleLocale = (code: string) => {
    if (code === autoAdded) setAutoAdded(null);
    setActiveLocales(prev => {
      const next = prev.includes(code) ? prev.filter(l => l !== code) : [...prev, code];
      if (next.length === 0) return prev;
      return next;
    });
    setSettingsDirty(true);
  };

  const pickRegion = (mode: RegionMode) => {
    // The region already chosen: its preset would wipe the dashboard's
    // languages set since (Iran: back to Persian only, no switcher).
    if (mode === regionMode) return;
    setRegionMode(mode);
    setAutoAdded(null);
    setSettingsDirty(true);
    if (mode !== 'multi') {
      const pinned = REGION_LOCALES[mode];
      setActiveLocales(pinned as string[]);
      setDefaultLocale(pinned[0]);
      setSiteMode('single_language');
    } else {
      setSiteMode('multi_language');
    }
  };

  if (brandingLoading || settingsLoading) return <LoadingCard />;
  if (isUnread(settings, settingsFailed)) return <SettingsUnread failed onRetry={() => void refetchSettings()} />;

  const current = forms[activeLocale] ?? {};
  // Turkey and Global pin one language. Iran keeps WebYar's brand, Toman and
  // gateways whatever the dashboard's languages are (shared/panelLanguages.ts).
  const languagesPinned = regionMode === 'turkey' || regionMode === 'global';
  // The dashboard is translated into these; the others are branding text only.
  // The default is always among them (the load above makes it a panel
  // language), so the Select never shows blank.
  // In Iran the active languages are the dashboard's only, so every language
  // it is translated into can be the default (the active ones first), and
  // picking one that is not active turns it on: the choice always takes. In
  // Multi they are the visitors' too, so the list keeps to the active ones
  // (turn one on under Languages first). Türkiye and Global keep theirs.
  const panelDefaultChoices: string[] = regionMode === 'iran'
    ? [
        ...activeLocales.filter(isPanelLocale),
        ...PANEL_LOCALES.filter((l) => !activeLocales.includes(l)),
      ]
    : activeLocales.filter(isPanelLocale);
  if (isPanelLocale(defaultLocale) && !panelDefaultChoices.includes(defaultLocale)) panelDefaultChoices.unshift(defaultLocale);
  const pickDefaultLocale = (code: string) => {
    // A language the list turned on for an earlier pick goes off again.
    const base = autoAdded && autoAdded !== code ? activeLocales.filter((l) => l !== autoAdded) : activeLocales;
    const adds = !base.includes(code);
    setActiveLocales(adds ? [...base, code] : base);
    setAutoAdded(adds ? code : autoAdded === code ? autoAdded : null);
    setDefaultLocale(code);
    setSettingsDirty(true);
  };
  // In Iran the active languages are the dashboard's only (visitors stay
  // Persian); in Multi they are the visitors' and customers' too; Türkiye and
  // Global pin one language for both.
  const languagesDescription =
    regionMode === 'iran'
      ? t('admin.brandingPage.settings.languages.description')
      : regionMode === 'multi'
        ? t('admin.brandingPage.settings.languages.descriptionMulti')
        : t('admin.brandingPage.settings.languages.descriptionPinned');
  const localeLabel = (code: string) => t(`admin.brandingPage.languages.${code}` as never);
  const regionTitle = (mode: RegionMode) => t(`admin.brandingPage.settings.region.modes.${mode}.title`);
  const regionDescription = (mode: RegionMode) => t(`admin.brandingPage.settings.region.modes.${mode}.description`);
  const regionCurrency = (mode: RegionMode) => t(`admin.brandingPage.settings.region.modes.${mode}.currency`);

  return (
    <div className="space-y-6">
      <Tabs value={settingsTab} onValueChange={setSettingsTab}>
        <AdminTabsList>
          <AdminTabsTrigger value="general"><Wrench className="h-4 w-4" />{t('admin.brandingPage.settings.tabs.general')}</AdminTabsTrigger>
          <AdminTabsTrigger value="region"><Flag className="h-4 w-4" />{t('admin.brandingPage.settings.tabs.region')}</AdminTabsTrigger>
          <AdminTabsTrigger value="languages"><Languages className="h-4 w-4" />{t('admin.brandingPage.settings.tabs.languages')}</AdminTabsTrigger>
          <AdminTabsTrigger value="billing"><CreditCard className="h-4 w-4" />{t('admin.brandingPage.settings.tabs.billing')}</AdminTabsTrigger>
          <AdminTabsTrigger value="localized"><Globe className="h-4 w-4" />{t('admin.brandingPage.settings.tabs.localized')}</AdminTabsTrigger>
        </AdminTabsList>

        {/* ── General Settings ── */}
        <TabsContent value="general" className="mt-4">
          <AdminPanel
            icon={Wrench}
            tone="info"
            title={t('admin.brandingPage.settings.general.title')}
            description={t('admin.brandingPage.settings.general.description')}
            action=<Button size="sm" onClick={handleSaveSettings} disabled={!settingsDirty}>
                  <Save className="h-4 w-4 me-1" />{t('admin.brandingPage.common.save')}
                </Button>
          >
          <div className="space-y-6">
              <div className="grid gap-5 md:grid-cols-2">
                <div className="grid gap-1.5">
                  <Label>{t('admin.brandingPage.settings.general.defaultLanguage')}</Label>
                  <p className="text-xs text-muted-foreground">{t('admin.brandingPage.settings.general.defaultLanguageHint')}</p>
                  <Select value={defaultLocale} onValueChange={pickDefaultLocale} disabled={languagesPinned}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {panelDefaultChoices.map(code => {
                        const l = ALL_LOCALES.find(x => x.code === code);
                        return <SelectItem key={code} value={code}>{l?.flag} {l ? localeLabel(l.code) : code}</SelectItem>;
                      })}
                    </SelectContent>
                  </Select>
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="platform-timezone">{t('admin.brandingPage.settings.general.timezone')}</Label>
                  <p className="text-xs text-muted-foreground">{t('admin.brandingPage.settings.general.timezoneHint')}</p>
                  <TimeZoneSelect
                    id="platform-timezone"
                    value={timezone}
                    onChange={(zone) => { setTimezone(zone); setSettingsDirty(true); }}
                    locale={uiLocale}
                    labels={{
                      search: t('admin.brandingPage.settings.general.timezoneSearch'),
                      noResults: t('admin.brandingPage.settings.general.timezoneNoResults'),
                      suggested: t('admin.brandingPage.settings.general.timezoneSuggested'),
                      all: t('admin.brandingPage.settings.general.timezoneAll'),
                    }}
                  />
                </div>
                <div className="grid gap-1.5">
                  <Label>{t('admin.brandingPage.settings.general.siteMode')}</Label>
                  <p className="text-xs text-muted-foreground">{t('admin.brandingPage.settings.general.siteModeHint')}</p>
                  <Select value={siteMode} onValueChange={(v) => { setSiteMode(v); setSettingsDirty(true); }} disabled={languagesPinned}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="multi_language">{t('admin.brandingPage.settings.general.multiLanguage')}</SelectItem>
                      <SelectItem value="single_language">{t('admin.brandingPage.settings.general.singleLanguage')}</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <Separator />



              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <div>
                    <Label className="text-sm font-medium">{t('admin.brandingPage.settings.general.maintenanceMode')}</Label>
                    <p className="text-xs text-muted-foreground">{t('admin.brandingPage.settings.general.maintenanceModeHint')}</p>
                  </div>
                  <Switch checked={maintenanceMode} onCheckedChange={(v) => { setMaintenanceMode(v); setSettingsDirty(true); }} />
                </div>
                {maintenanceMode && (
                  <div className="grid gap-1.5">
                    <Label>{t('admin.brandingPage.settings.general.maintenanceMessage')}</Label>
                    <Textarea value={maintenanceMessage} onChange={e => { setMaintenanceMessage(e.target.value); setSettingsDirty(true); }} placeholder={t('admin.brandingPage.settings.general.maintenancePlaceholder')} className="min-h-[80px]" />
                  </div>
                )}
              </div>
            </div>
          </AdminPanel>
        </TabsContent>

        {/* ── Country / Region ── */}
        <TabsContent value="region" className="mt-4">
          <AdminPanel
            icon={Flag}
            tone="success"
            title={t('admin.brandingPage.settings.region.title')}
            description={t('admin.brandingPage.settings.region.description')}
            action=<Button size="sm" onClick={handleSaveSettings} disabled={!settingsDirty}>
                  <Save className="h-4 w-4 me-1" />{t('admin.brandingPage.common.save')}
                </Button>
          >
          <div className="space-y-4">
              <div className="grid gap-3 sm:grid-cols-2">
                {REGION_MODES.map((mode) => {
                  const meta = REGION_META[mode];
                  const selected = regionMode === mode;
                  return (
                    <button
                      key={mode}
                      onClick={() => pickRegion(mode)}
                      type="button"
                      className={`min-w-0 text-start rounded-xl border p-4 transition-colors ${
                        selected ? 'border-primary/50 bg-primary/10 ring-2 ring-primary/30' : 'border-border bg-muted/20 hover:bg-muted/40'
                      }`}
                    >
                      <div className="flex items-center gap-2">
                        <span className="text-xl">{meta.flag}</span>
                        <span className="text-sm font-semibold text-foreground">{regionTitle(mode)}</span>
                        {selected && <Badge className="ms-auto text-[10px]">{t('admin.brandingPage.common.active')}</Badge>}
                      </div>
                      <p className="text-xs text-muted-foreground mt-2">{regionDescription(mode)}</p>
                      <div className="flex flex-wrap gap-2 mt-3">
                        <Badge variant="outline" className="text-[10px]">{meta.languages}</Badge>
                        <Badge variant="secondary" className="text-[10px]">{regionCurrency(mode)}</Badge>
                      </div>
                    </button>
                  );
                })}
              </div>
              <Separator />
              <p className="text-xs text-muted-foreground">
                {t('admin.brandingPage.settings.region.currentMode')} <strong className="text-foreground">{regionTitle(regionMode)}</strong>
                {' · '}{t('admin.brandingPage.settings.region.languages')}{' '}
                <strong className="text-foreground">{REGION_META[regionMode].languages}</strong>{' · '}
                {t('admin.brandingPage.settings.region.currency')}{' '}
                <strong className="text-foreground">{regionCurrency(regionMode)}</strong>
              </p>
            </div>
          </AdminPanel>
        </TabsContent>

        {/* ── Languages ── */}
        <TabsContent value="languages" className="mt-4">
          {languagesPinned && (
            <div className="mb-4 flex items-start gap-2.5 rounded-xl border border-primary/20 bg-primary/5 p-3.5 text-sm text-muted-foreground sm:p-4">
              <Info className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden />
              <p className="min-w-0">{REGION_META[regionMode].flag} {t('admin.brandingPage.settings.languages.locked', { languages: REGION_META[regionMode].languages })}</p>
            </div>
          )}
          {regionMode === 'iran' && (
            <div className="mb-4 flex items-start gap-2.5 rounded-xl border border-primary/20 bg-primary/5 p-3.5 text-sm text-muted-foreground sm:p-4">
              <Info className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden />
              <p className="min-w-0">{REGION_META.iran.flag} {t('admin.brandingPage.settings.languages.iranNote')}</p>
            </div>
          )}
          <AdminPanel
            icon={Languages}
            tone="sky"
            title={t('admin.brandingPage.settings.languages.title')}
            description={languagesDescription}
            action=<Button size="sm" onClick={handleSaveSettings} disabled={!settingsDirty}>
                  <Save className="h-4 w-4 me-1" />{t('admin.brandingPage.common.save')}
                </Button>
          >
          <div>
              <div className="grid gap-2 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4">
                {ALL_LOCALES.map(l => {
                  const isActive = activeLocales.includes(l.code);
                  const isDefault = defaultLocale === l.code;
                  return (
                    <button
                      key={l.code}
                      onClick={() => { if (!isDefault && !languagesPinned) toggleLocale(l.code); }}
                      disabled={languagesPinned}
                      type="button"
                      className={`flex min-w-0 items-center gap-3 px-3 py-2.5 rounded-lg border transition-colors text-start disabled:cursor-not-allowed disabled:opacity-60 ${
                        isActive ? 'bg-primary/10 border-primary/30 text-foreground' : 'bg-muted/30 border-border text-muted-foreground hover:bg-muted/50'
                      } ${isDefault ? 'ring-2 ring-primary/50' : ''}`}
                    >
                      <span className="text-lg">{l.flag}</span>
                      <div className="flex-1 min-w-0">
                        <div className="text-sm font-medium truncate">{localeLabel(l.code)}</div>
                        <div className="text-xs text-muted-foreground">
                          {l.code}
                          {!isPanelLocale(l.code) && <> · {t('admin.brandingPage.settings.languages.textOnly')}</>}
                        </div>
                      </div>
                      {isDefault && <Badge variant="default" className="text-[10px] shrink-0">{t('admin.brandingPage.common.default')}</Badge>}
                      {isActive && !isDefault && <Badge variant="outline" className="text-[10px] shrink-0">{t('admin.brandingPage.common.active')}</Badge>}
                    </button>
                  );
                })}
              </div>
            </div>
          </AdminPanel>
        </TabsContent>

        {/* ── Payment Gateways per Locale ── */}
        <TabsContent value="billing" className="mt-4">
          <AdminPanel
            icon={CreditCard}
            tone="warning"
            title={t('admin.brandingPage.settings.billing.title')}
            description={t('admin.brandingPage.settings.billing.description')}
            action=<Button size="sm" onClick={handleSaveSettings} disabled={!settingsDirty}>
                  <Save className="h-4 w-4 me-1" />{t('admin.brandingPage.common.save')}
                </Button>
          >
          <div>
              <Table className="admin-table-cards">
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('admin.brandingPage.settings.billing.language')}</TableHead>
                    <TableHead>{t('admin.brandingPage.settings.billing.gateway')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {activeLocales.map(code => {
                    const l = ALL_LOCALES.find(x => x.code === code);
                    return (
                      <TableRow key={code}>
                        <TableCell className="font-medium" data-primary data-label={t('admin.brandingPage.settings.billing.language')}>
                          <span className="inline-flex items-center gap-2">
                            <span>{l?.flag}</span>{l ? localeLabel(l.code) : code}
                            {code === defaultLocale && <Badge variant="outline" className="text-[10px]">{t('admin.brandingPage.common.default')}</Badge>}
                          </span>
                        </TableCell>
                        <TableCell data-label={t('admin.brandingPage.settings.billing.gateway')}>
                          <Select
                            value={shownBillingProvider(code)}
                            onValueChange={(v) => {
                              setLocaleBillingProviders(prev => ({ ...prev, [code]: v }));
                              setSettingsDirty(true);
                            }}
                          >
                            <SelectTrigger className="w-52 max-w-full"><SelectValue /></SelectTrigger>
                            <SelectContent>
                              {billingProviders.map(p => (
                                <SelectItem key={p.value} value={p.value}>{p.value === 'none' ? t('admin.brandingPage.settings.billing.none') : p.label}</SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          </AdminPanel>
        </TabsContent>

        {/* ── Localized Text ── */}
        <TabsContent value="localized" className="mt-4">
          {isUnread(rows, brandingFailed) ? <SettingsUnread failed onRetry={() => void refetchBranding()} /> : <AdminPanel
            icon={Globe}
            tone="violet"
            title={t('admin.brandingPage.settings.localized.title')}
            description={t('admin.brandingPage.settings.localized.description')}
          >
            <div className="space-y-4">
              <Tabs value={activeLocale} onValueChange={setActiveLocale}>
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                  <AdminTabsList className="sm:max-w-[calc(100%-10rem)]">
                    {activeLocales.map((code) => {
                      const l = ALL_LOCALES.find(x => x.code === code);
                      return (
                        <AdminTabsTrigger key={code} value={code} className="gap-1.5">
                          {l?.flag} {l ? localeLabel(l.code) : code}
                          {code === defaultLocale && <Badge variant="outline" className="text-[10px] px-1 py-0">{t('admin.brandingPage.common.default')}</Badge>}
                          {dirtyLocales.has(code) && <Badge variant="secondary" className="text-[10px] px-1 py-0">{t('admin.brandingPage.common.unsaved')}</Badge>}
                        </AdminTabsTrigger>
                      );
                    })}
                  </AdminTabsList>
                  <Button size="sm" onClick={() => handleSaveBranding(activeLocale)} disabled={!dirtyLocales.has(activeLocale) || upsert.isPending}>
                    {upsert.isPending ? <Loader2 className="h-4 w-4 animate-spin me-1" /> : <Save className="h-4 w-4 me-1" />}
                    {t('admin.brandingPage.settings.localized.saveLocale', { locale: activeLocale.toUpperCase() })}
                  </Button>
                </div>
                {activeLocales.map((code) => (
                  <TabsContent key={code} value={code} className="mt-4">
                    <div className="grid gap-5 md:grid-cols-2">
                      {LOCALIZED_FIELDS.map((f) => {
                        const label = t(`admin.brandingPage.settings.localized.fields.${f.key}.label` as never);
                        return <FieldRow key={f.key} label={label} desc={f.hasDescription ? t(`admin.brandingPage.settings.localized.fields.${f.key}.hint` as never) : undefined} value={(current as Record<string, unknown> | undefined)?.[f.key] as string ?? ''} onChange={(v) => setField(code, f.key, v)} placeholder={t('admin.brandingPage.settings.localized.placeholder', { field: label })} />;
                      })}
                    </div>
                  </TabsContent>
                ))}
              </Tabs>
            </div>
          </AdminPanel>}
        </TabsContent>
      </Tabs>
    </div>
  );
}

// ── Domain URLs Section ──
// NOTE: Widget URLs (loader/asset/public/api) have been moved to
// Super Admin → Widget settings → URLs. They are intentionally
// NOT editable here anymore — widget_platform_settings is the single source of truth.
const DOMAIN_FIELDS: { key: keyof PlatformDomains; placeholder: string }[] = [
  { key: 'primary_domain', placeholder: 'example.com' },
  { key: 'canonical_base_url', placeholder: 'https://example.com' },
  { key: 'app_base_url', placeholder: 'https://app.example.com' },
  { key: 'api_base_url', placeholder: 'https://api.example.com' },
  { key: 'public_base_url', placeholder: 'https://example.com' },
  { key: 'help_center_base_url', placeholder: 'https://help.example.com' },
  { key: 'email_base_url', placeholder: 'https://example.com' },
];

function DomainUrlsSection() {
  const { t } = useTranslation();
  const { data: domains, isLoading, isError, refetch } = usePlatformDomains();
  const update = useUpdatePlatformDomains();
  const [form, setForm] = useState<Partial<PlatformDomains>>({});
  const [dirty, setDirty] = useState(false);

  // A refetch never overwrites edits not saved yet.
  useEffect(() => { if (domains && !dirty) setForm(domains); }, [domains, dirty]);

  const set = (key: keyof PlatformDomains, val: string) => { setForm((p) => ({ ...p, [key]: val })); setDirty(true); };

  const handleSave = () => {
    const { id, created_at, updated_at, ...rest } = form;
    update.mutate(rest, {
      onSuccess: () => { toast({ title: t('admin.brandingPage.domains.saved') }); setDirty(false); },
      onError: (e) => toast({ title: t('admin.brandingPage.common.error'), description: e.message, variant: 'destructive' }),
    });
  };

  if (isLoading) return <LoadingCard />;
  if (isUnread(domains, isError)) return <SettingsUnread failed onRetry={() => void refetch()} />;

  return (
    <AdminPanel
      icon={Link2}
      tone="neutral"
      title={t('admin.brandingPage.domains.title')}
      description={t('admin.brandingPage.domains.description')}
      action=<Button size="sm" onClick={handleSave} disabled={!dirty || update.isPending}>
            {update.isPending ? <Loader2 className="h-4 w-4 animate-spin me-1" /> : <Save className="h-4 w-4 me-1" />}{t('admin.brandingPage.common.save')}
          </Button>
    >
    <div>
        <div className="grid gap-5 md:grid-cols-2">
          {DOMAIN_FIELDS.map((f) => (
            <FieldRow key={f.key} label={t(`admin.brandingPage.domains.fields.${f.key}.label` as never)} desc={t(`admin.brandingPage.domains.fields.${f.key}.hint` as never)} value={(form as Record<string, unknown>)?.[f.key] as string ?? ''} onChange={(v) => set(f.key, v)} placeholder={f.placeholder} />
          ))}
        </div>
      </div>
    </AdminPanel>
  );
}

// ── Email settings: gone ──
/**
 * Super Admin → Branding used to have an Email settings tab, last with one
 * field, "Reply-to email". It set no Reply-To on any mail and was read by
 * nothing (the offline-message fallback reads a workspace's own row, never
 * this platform one). Reply-To is the email provider's, like From: it is the
 * provider's Reply-To field under Super Admin → Providers → Email, which
 * every message carries when it is set, and that page offers a value once
 * typed here while the provider has none. The other six fields went earlier
 * for the same reason: a setting the runtime never reads is worse than no
 * setting, because it looks like it worked.
 */

/**
 * A tab kept for this browser tab's session: switching the dashboard's
 * language re-mounts the app while the new messages load (src/i18n), and the
 * page should come back where it was (a new default saved under Settings →
 * General switches it).
 */
function useSessionTab(key: string, initial: string): [string, (next: string) => void] {
  const [value, setValue] = useState(() => {
    try {
      return window.sessionStorage.getItem(key) || initial;
    } catch {
      return initial;
    }
  });
  const set = (next: string) => {
    setValue(next);
    try {
      window.sessionStorage.setItem(key, next);
    } catch {
      /* storage unavailable: the tab still changes */
    }
  };
  return [value, set];
}

// ── Loading placeholder ──
function LoadingCard() {
  return (
    <Card className="shadow-sm">
      <CardContent className="flex items-center justify-center py-12">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </CardContent>
    </Card>
  );
}

// ── Main Page ──
export default function AdminBrandingPage() {
  const { t } = useTranslation();
  const [tab, setTab] = useSessionTab('branding-tab', 'identity');
  // Another tab unmounts the email templates' editor, edits and all: leaving
  // it with unsaved changes asks first.
  const [emailTemplatesDirty, setEmailTemplatesDirty] = useState(false);
  const changeTab = (next: string) => {
    if (tab === 'email-templates' && next !== tab && emailTemplatesDirty
      && !window.confirm(t('admin.brandingPage.emailTemplates.unsaved.leave'))) return;
    setTab(next);
  };
  return (
    <div className="mx-auto w-full max-w-5xl space-y-6 animate-fade-in">
      <AdminPageHeader icon={Palette} title={t('admin.brandingPage.title')} description={t('admin.brandingPage.subtitle')} />

      <Tabs value={tab} onValueChange={changeTab}>
        <AdminTabsList>
          <AdminTabsTrigger value="identity"><Palette className="h-4 w-4" />{t('admin.brandingPage.tabs.identity')}</AdminTabsTrigger>
          <AdminTabsTrigger value="settings"><Settings2 className="h-4 w-4" />{t('admin.brandingPage.tabs.settings')}</AdminTabsTrigger>
          <AdminTabsTrigger value="email-templates"><Mail className="h-4 w-4" />{t('admin.brandingPage.tabs.emailTemplates')}</AdminTabsTrigger>
          <AdminTabsTrigger value="ui-defaults"><Type className="h-4 w-4" />{t('admin.brandingPage.tabs.uiDefaults')}</AdminTabsTrigger>
          <AdminTabsTrigger value="domains"><Link2 className="h-4 w-4" />{t('admin.brandingPage.tabs.domains')}</AdminTabsTrigger>
        </AdminTabsList>
        <TabsContent value="identity" className="mt-4"><VisualIdentitySection /></TabsContent>
        <TabsContent value="ui-defaults" className="mt-4"><UiDefaultsSection /></TabsContent>

        <TabsContent value="settings" className="mt-4"><SettingsSection /></TabsContent>
        <TabsContent value="email-templates" className="mt-4"><EmailTemplatesTab onDirtyChange={setEmailTemplatesDirty} /></TabsContent>
        <TabsContent value="domains" className="mt-4"><DomainUrlsSection /></TabsContent>
      </Tabs>
    </div>
  );
}
