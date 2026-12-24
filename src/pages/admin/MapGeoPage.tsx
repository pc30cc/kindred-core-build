import { useEffect, useMemo, useState } from 'react';
import { useTranslation, type TranslationKey } from '@/i18n';
import { Tabs, TabsContent } from '@/components/ui/tabs';
import { AdminPageHeader, AdminPanel, AdminTabsList, AdminTabsTrigger, StatTile, StatusPill } from '@/components/admin/AdminUi';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Loader2, MapPin, AlertTriangle, CheckCircle2, RefreshCw, Trash2, PlayCircle, Save, Undo2, Globe2, Database, DownloadCloud, Layers, SlidersHorizontal, Stethoscope, Radio, Search, Map as MapIcon } from 'lucide-react';
import { toast } from '@/lib/toast';
import { mapGeoApi, type MapGeoSettings, type MaxmindRuntimeHealth } from '@/lib/map-geo-api';
import { NumberInput } from '@/components/admin/settings/NumberInput';
import { MapTilesPreview } from '@/components/admin/MapTilesPreview';
import { unknownTilePlaceholders } from '../../../shared/mapTiles';
import { tileAddressProblem } from '../../../shared/platformFields';
import { fieldProblemText, refusalText } from '@/lib/refusedFields';
import { changedPart, withMyChanges } from '@/lib/changedPart';
import { useUnsavedChanges } from '@/features/unsaved/unsavedChanges';

/**
 * Tile provider presets — all free / no-key sources, picked for visual
 * variety: standard, light/minimal, dark, and topographic. Operators can
 * still type a custom URL template; the preset just fills the two fields.
 *
 * NOTE: Carto and Stadia ask for attribution — we surface the canonical
 * strings so the map UI stays compliant. OSM is the safe default.
 */

type MapGeoHealth = MaxmindRuntimeHealth & {
  tiles?: { configured: boolean; health_status: string };
};

/** The database is looked for once a day at most (server/services/geo/maxmindUpdater.ts). */
const MIN_UPDATE_HOURS = 24;

const errorMessage = (e: unknown) => (e as { message?: string } | null)?.message ?? '';

/**
 * MaxMind Local runtime diagnostics.
 *
 * The point of this panel is that geo degradation is NEVER silent: if the
 * provider is enabled but the .mmdb file is missing, unreadable or corrupt,
 * the admin sees exactly which of those it is — while visitors keep working
 * on fallback sources.
 */
function MaxmindRuntimePanel({ health, t }: { health: MaxmindRuntimeHealth | null; t: (k: string) => string }) {
  if (!health?.maxmind_local) return null;
  const m = health.maxmind_local;
  const u = health.maxmind_update;
  const yn = (v: boolean) => (v ? t('admin.mapGeo.runtime.yes') : t('admin.mapGeo.runtime.no'));
  const rows: Array<[string, string]> = [
    [t('admin.mapGeo.runtime.enabled'), m.enabled ? t('admin.mapGeo.runtime.enabledLabel') : t('admin.mapGeo.runtime.disabledLabel')],
    [t('admin.mapGeo.runtime.path'), m.db_path || '—'],
    [t('admin.mapGeo.runtime.fileExists'), yn(m.file_exists)],
    [t('admin.mapGeo.runtime.readable'), yn(m.readable)],
    [t('admin.mapGeo.runtime.usable'), yn(m.usable)],
    [t('admin.mapGeo.runtime.modified'), m.mtime ?? '—'],
    [t('admin.mapGeo.runtime.buildEpoch'), m.build_epoch ?? '—'],
    [t('admin.mapGeo.runtime.edition'), m.database_type ?? '—'],
    [t('admin.mapGeo.runtime.autoUpdate'), u?.enabled ? t('admin.mapGeo.runtime.enabledLabel') : t('admin.mapGeo.runtime.disabledLabel')],
    [t('admin.mapGeo.runtime.lastUpdate'), u?.last_status === 'success' && u?.last_run_at ? u.last_run_at : t('admin.mapGeo.runtime.never')],
    [t('admin.mapGeo.runtime.lastError'), u?.last_error ?? '—'],
  ];
  return (
    <div className="space-y-3">
      {health.degraded && (
        <Alert variant="destructive">
          <AlertTriangle className="h-4 w-4" />
          <AlertTitle>{t('admin.mapGeo.runtime.degradedTitle')}</AlertTitle>
          <AlertDescription>{t('admin.mapGeo.runtime.degraded')}</AlertDescription>
        </Alert>
      )}
      <div className="rounded-xl border bg-muted/20 p-3 sm:p-4">
        <div className="mb-2 flex flex-wrap items-center gap-2">
          {m.ok ? <CheckCircle2 className="h-4 w-4 text-success" /> : <AlertTriangle className="h-4 w-4 text-warning" />}
          <span className="text-sm font-semibold">{t('admin.mapGeo.runtime.title')}</span>
          <span className="ms-auto">
            <StatusPill tone={m.ok ? 'success' : 'danger'}>
              {m.ok ? t('admin.mapGeo.maxmind.statusOk') : t('admin.mapGeo.maxmind.statusFail')}
            </StatusPill>
          </span>
        </div>
        <dl className="grid gap-x-6 text-xs sm:grid-cols-2">
          {rows.map(([k, v]) => (
            <div key={k} className="flex min-w-0 items-start justify-between gap-3 border-b border-border/50 py-1.5">
              <dt className="shrink-0 text-muted-foreground">{k}</dt>
              <dd className="min-w-0 break-all text-end font-mono text-[11px] text-foreground" dir="ltr" data-latin-digits="">{v}</dd>
            </div>
          ))}
        </dl>
        {m.error && <p className="mt-2 text-xs text-destructive break-all">{m.error}</p>}
      </div>
    </div>
  );
}

const TILE_PRESETS: Array<{
  id: string;
  labelKey: string;
  theme: 'light' | 'dark' | 'standard' | 'topo';
  url: string;
  attribution: string;
  maxZoom: number;
}> = [
  {
    id: 'osm',
    labelKey: 'osm',
    theme: 'standard',
    url: 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',
    attribution: '© OpenStreetMap contributors',
    maxZoom: 19,
  },
  {
    id: 'carto-voyager',
    labelKey: 'cartoVoyager',
    theme: 'standard',
    url: 'https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png',
    attribution: '© OpenStreetMap contributors © CARTO',
    maxZoom: 20,
  },
  {
    id: 'carto-positron',
    labelKey: 'cartoPositron',
    theme: 'light',
    url: 'https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png',
    attribution: '© OpenStreetMap contributors © CARTO',
    maxZoom: 20,
  },
  {
    id: 'carto-positron-nolabels',
    labelKey: 'cartoPositronNoLabels',
    theme: 'light',
    url: 'https://{s}.basemaps.cartocdn.com/light_nolabels/{z}/{x}/{y}{r}.png',
    attribution: '© OpenStreetMap contributors © CARTO',
    maxZoom: 20,
  },
  {
    id: 'carto-dark',
    labelKey: 'cartoDark',
    theme: 'dark',
    url: 'https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png',
    attribution: '© OpenStreetMap contributors © CARTO',
    maxZoom: 20,
  },
  {
    id: 'carto-dark-nolabels',
    labelKey: 'cartoDarkNoLabels',
    theme: 'dark',
    url: 'https://{s}.basemaps.cartocdn.com/dark_nolabels/{z}/{x}/{y}{r}.png',
    attribution: '© OpenStreetMap contributors © CARTO',
    maxZoom: 20,
  },
  {
    id: 'stadia-smooth',
    labelKey: 'stadiaSmooth',
    theme: 'light',
    url: 'https://tiles.stadiamaps.com/tiles/alidade_smooth/{z}/{x}/{y}{r}.png',
    attribution: '© Stadia Maps © OpenMapTiles © OpenStreetMap contributors',
    maxZoom: 20,
  },
  {
    id: 'stadia-smooth-dark',
    labelKey: 'stadiaSmoothDark',
    theme: 'dark',
    url: 'https://tiles.stadiamaps.com/tiles/alidade_smooth_dark/{z}/{x}/{y}{r}.png',
    attribution: '© Stadia Maps © OpenMapTiles © OpenStreetMap contributors',
    maxZoom: 20,
  },
  {
    id: 'esri-gray',
    labelKey: 'esriGray',
    theme: 'light',
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}',
    attribution: 'Tiles © Esri',
    maxZoom: 16,
  },
  {
    id: 'esri-dark-gray',
    labelKey: 'esriDarkGray',
    theme: 'dark',
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}',
    attribution: 'Tiles © Esri',
    maxZoom: 16,
  },
  {
    id: 'opentopo',
    labelKey: 'openTopo',
    theme: 'topo',
    url: 'https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png',
    attribution: 'Map data: © OpenStreetMap contributors, SRTM | Map style: © OpenTopoMap (CC-BY-SA)',
    maxZoom: 17,
  },
];

/**
 * Map & Geo settings page.
 *
 * Edits are kept in a local `draft` and only persisted when the operator
 * clicks "Save settings" in the active tab. Each tab saves only its own
 * section, with an "unsaved changes" indicator + Reset button.
 */
export default function MapGeoPage() {
  const { t } = useTranslation();
  const [settings, setSettings] = useState<MapGeoSettings | null>(null);
  const [draft, setDraft] = useState<MapGeoSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [health, setHealth] = useState<MapGeoHealth | null>(null);
  const [testIp, setTestIp] = useState('');
  const [testResult, setTestResult] = useState<unknown>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const s = await mapGeoApi.getSettings();
      setSettings(s.settings);
      setDraft(s.settings);
      mapGeoApi.health().then(setHealth).catch(() => setHealth(null));
    } catch (e: unknown) {
      const msg = errorMessage(e) || t('admin.mapGeo.loadError');
      setLoadError(msg);
      toast.error(msg);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, []);

  /** Persist what was changed in a tab's sections (one or more) in one PUT; the other tabs' edits stay unsaved. */
  const saveSections = async (sections: (keyof MapGeoSettings)[]) => {
    if (!draft || !settings) return;
    setSaving(true);
    try {
      const patch: Record<string, unknown> = {};
      for (const s of sections) if (isDirty(s)) patch[s] = changedPart(settings[s], draft[s]);
      const r = await mapGeoApi.updateSettings(patch as Partial<MapGeoSettings>);
      setSettings(r.settings);
      // What is stored now, another admin's changes included, with the edits
      // that wait for their own save: the other tabs', and those made while
      // this one ran.
      const sent = { ...settings, ...Object.fromEntries(sections.map((s) => [s, draft[s]])) };
      setDraft((prev) => (prev ? withMyChanges(sent, prev, r.settings) : r.settings));
      toast.success(t('admin.mapGeo.saved'));
      mapGeoApi.health().then(setHealth).catch(() => {});
    } catch (e: unknown) {
      toast.error(refusalText(e, t, t('admin.mapGeo.saveError'), {
        raw_ip_retention_days: t('admin.mapGeo.geo.rawIpRetentionDays'),
        cache_ttl_seconds: t('admin.mapGeo.geo.cacheTtlSeconds'),
        interval_hours: t('admin.mapGeo.updates.intervalHours'),
        url_template: t('admin.mapGeo.tiles.urlTemplate'),
        min_zoom: t('admin.mapGeo.tiles.minZoom'),
        max_zoom: t('admin.mapGeo.tiles.maxZoom'),
        height_px: t('admin.mapGeo.display.height'),
        default_center_lat: t('admin.mapGeo.display.defaultLat'),
        default_center_lng: t('admin.mapGeo.display.defaultLng'),
        default_zoom: t('admin.mapGeo.display.defaultZoom'),
        live_refresh_ms: t('admin.mapGeo.presence.liveRefresh'),
        heartbeat_interval_ms: t('admin.mapGeo.presence.heartbeat'),
        stale_after_ms: t('admin.mapGeo.presence.staleAfter'),
      }));
    } finally {
      setSaving(false);
    }
  };

  /** Compare draft vs persisted for a single section (shallow JSON eq). */
  const isDirty = (section: keyof MapGeoSettings): boolean => {
    if (!draft || !settings) return false;
    return JSON.stringify(draft[section]) !== JSON.stringify(settings[section]);
  };
  useUnsavedChanges(!!draft && (Object.keys(draft) as (keyof MapGeoSettings)[]).some(isDirty));

  /** Revert one tab's draft back to the last persisted state. */
  const resetSection = (section: keyof MapGeoSettings) => {
    if (!settings || !draft) return;
    setDraft({ ...draft, [section]: settings[section] });
  };

  /** Patch helper: update a nested field on the draft for a given section. */
  const setField = <K extends keyof MapGeoSettings>(section: K, patch: Partial<MapGeoSettings[K]>) => {
    setDraft((prev) => prev ? { ...prev, [section]: { ...(prev[section] as object), ...patch } } : prev);
  };

  if (loading) {
    return <div className="flex items-center justify-center p-12"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>;
  }

  if (loadError || !settings || !draft) {
    return (
      <div className="mx-auto max-w-3xl space-y-4">
        <AdminPageHeader icon={MapPin} title={t('admin.mapGeo.title')} description={t('admin.mapGeo.subtitle')} />
        <Alert variant="destructive">
          <AlertTriangle className="h-4 w-4" />
          <AlertTitle>{t('admin.mapGeo.apiUnavailable.title')}</AlertTitle>
          <AlertDescription>
            {loadError || t('admin.mapGeo.apiUnavailable.settingsUnavailable')}
            <div className="mt-2 text-xs opacity-80">
              {t('admin.mapGeo.apiUnavailable.beforeEndpoint')} <code>/api/admin/map-geo/*</code>.
              {' '}{t('admin.mapGeo.apiUnavailable.afterEndpoint')}
            </div>
          </AlertDescription>
        </Alert>
        <Button variant="outline" onClick={load}><RefreshCw className="h-4 w-4 me-2" />{t('admin.mapGeo.actions.retry')}</Button>
      </div>
    );
  }

  // Saving a period removes the raw IPs older than it: an emptied field is not 0.
  const retentionDays = draft.geo.raw_ip_retention_days;
  const retentionDaysValid = retentionDays !== null && Number.isInteger(retentionDays) && retentionDays >= 0 && retentionDays <= 365;
  const unknownPlaceholders = unknownTilePlaceholders(draft.tiles.url_template ?? '');
  // An address or a pair of zooms stored earlier may stay until it is edited.
  const addressProblem = draft.tiles.url_template === settings.tiles.url_template ? null : tileAddressProblem(draft.tiles.url_template ?? '');
  const zoomOrderWrong = draft.tiles.min_zoom > draft.tiles.max_zoom
    && (draft.tiles.min_zoom !== settings.tiles.min_zoom || draft.tiles.max_zoom !== settings.tiles.max_zoom);
  const tilesUnconfigured = !settings.tiles.url_template;
  const currentPreset = TILE_PRESETS.find((p) => p.url === settings.tiles.url_template);
  const tilesHealthLabel = (status: string) => (
    status === 'healthy' ? t('admin.mapGeo.diagnostics.healthy')
      : status === 'unconfigured' ? t('admin.mapGeo.diagnostics.unconfigured')
      : status === 'fallback' ? t('admin.mapGeo.diagnostics.fallbackStatus')
      : t('admin.mapGeo.diagnostics.disabled')
  );

  /** Footer with Save / Reset for one or more sections of the draft. */
  const SectionFooter = ({ sections, valid = true }: { sections: (keyof MapGeoSettings)[]; valid?: boolean }) => {
    const dirty = sections.some((s) => isDirty(s));
    return (
      <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t pt-4">
        <div className="text-xs text-muted-foreground">
          {dirty ? <span className="text-warning font-medium">● {t('admin.mapGeo.actions.unsaved')}</span> : <span>{t('admin.mapGeo.actions.allSaved')}</span>}
        </div>
        <div className="ms-auto flex gap-2">
          <Button variant="ghost" size="sm" onClick={() => sections.forEach(resetSection)} disabled={!dirty || saving}>
            <Undo2 className="h-4 w-4 me-2" />{t('admin.mapGeo.actions.reset')}
          </Button>
          <Button size="sm" onClick={() => saveSections(sections)} disabled={!dirty || !valid || saving}>
            {saving ? <Loader2 className="h-4 w-4 me-2 animate-spin" /> : <Save className="h-4 w-4 me-2" />}
            {t('admin.mapGeo.actions.save')}
          </Button>
        </div>
      </div>
    );
  };

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <AdminPageHeader
        icon={MapPin}
        title={t('admin.mapGeo.title')}
        description={t('admin.mapGeo.subtitle')}
        meta={settings.geo.enabled
          ? <StatusPill tone="success" icon={Globe2}>{t('admin.mapGeo.runtime.enabledLabel')}</StatusPill>
          : <StatusPill tone="neutral" icon={Globe2}>{t('admin.mapGeo.runtime.disabledLabel')}</StatusPill>}
        actions={(
          <Button variant="outline" onClick={load}><RefreshCw className="h-4 w-4 me-2" />{t('adminPages.aiMapSeo.map.refresh')}</Button>
        )}
      />

      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <StatTile
          icon={Globe2}
          tone={settings.geo.enabled ? 'success' : 'neutral'}
          label={t('adminPages.aiMapSeo.map.tileGeo')}
          value={settings.geo.enabled ? t('admin.mapGeo.runtime.enabledLabel') : t('admin.mapGeo.runtime.disabledLabel')}
          hint={settings.geo.default_provider === 'none' ? t('admin.mapGeo.geo.providers.none') : 'MaxMind Local'}
        />
        <StatTile
          icon={Database}
          tone={!health?.maxmind_local ? 'neutral' : health.maxmind_local.ok ? 'success' : 'danger'}
          label={t('adminPages.aiMapSeo.map.tileDatabase')}
          value={!health?.maxmind_local ? '—' : health.maxmind_local.ok ? t('admin.mapGeo.maxmind.statusOk') : t('admin.mapGeo.maxmind.statusFail')}
          hint={health?.maxmind_local?.database_type ? <bdi dir="ltr" data-latin-digits="">{health.maxmind_local.database_type}</bdi> : undefined}
        />
        <StatTile
          icon={DownloadCloud}
          tone="violet"
          label={t('adminPages.aiMapSeo.map.tileUpdates')}
          value={settings.maxmind_update.mode === 'auto' ? t('admin.mapGeo.updates.modeAuto') : t('admin.mapGeo.updates.modeManual')}
          hint={health?.maxmind_update?.last_status === 'success' && health?.maxmind_update?.last_run_at
            ? new Date(health.maxmind_update.last_run_at).toLocaleString()
            : t('admin.mapGeo.runtime.never')}
        />
        <StatTile
          icon={Layers}
          tone={tilesUnconfigured ? 'danger' : 'sky'}
          label={t('adminPages.aiMapSeo.map.tileTiles')}
          value={!health?.tiles ? (tilesUnconfigured ? t('admin.mapGeo.diagnostics.unconfigured') : '—') : tilesHealthLabel(health.tiles.health_status)}
          hint={currentPreset ? t(`admin.mapGeo.tiles.presets.${currentPreset.labelKey}` as TranslationKey) : t('admin.mapGeo.tiles.custom')}
        />
      </div>

      {tilesUnconfigured && (
        <Alert variant="destructive">
          <AlertTriangle className="h-4 w-4" />
          <AlertTitle>{t('admin.mapGeo.tiles.notConfigured')}</AlertTitle>
          <AlertDescription>{t('admin.mapGeo.tiles.notConfiguredDesc')}</AlertDescription>
        </Alert>
      )}

      <Tabs defaultValue="geo">
        <AdminTabsList>
          <AdminTabsTrigger value="geo"><Globe2 className="h-4 w-4" />{t('admin.mapGeo.tabs.geo')}</AdminTabsTrigger>
          <AdminTabsTrigger value="maxmind"><Database className="h-4 w-4" />{t('admin.mapGeo.tabs.maxmind')}</AdminTabsTrigger>
          <AdminTabsTrigger value="updates"><DownloadCloud className="h-4 w-4" />{t('admin.mapGeo.tabs.updates')}</AdminTabsTrigger>
          <AdminTabsTrigger value="tiles"><Layers className="h-4 w-4" />{t('admin.mapGeo.tabs.tiles')}</AdminTabsTrigger>
          <AdminTabsTrigger value="behavior"><SlidersHorizontal className="h-4 w-4" />{t('admin.mapGeo.tabs.behavior')}</AdminTabsTrigger>
          <AdminTabsTrigger value="diagnostics"><Stethoscope className="h-4 w-4" />{t('admin.mapGeo.tabs.diagnostics')}</AdminTabsTrigger>
        </AdminTabsList>

        {/* GEO CORE */}
        <TabsContent value="geo" className="mt-4">
          <AdminPanel icon={Globe2} tone="success" title={t('admin.mapGeo.tabs.geo')}>
            <div className="space-y-5">
              <div className="flex items-center justify-between gap-4">
                <div className="min-w-0"><Label>{t('admin.mapGeo.geo.enabled')}</Label><p className="text-xs text-muted-foreground">{t('admin.mapGeo.geo.enabledHint')}</p></div>
                <Switch checked={draft.geo.enabled} onCheckedChange={(v) => setField('geo', { enabled: v })} /></div>
              <div className="space-y-2"><Label>{t('admin.mapGeo.geo.defaultProvider')}</Label>
                <Select value={draft.geo.default_provider} onValueChange={(v) => setField('geo', { default_provider: v })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent><SelectItem value="maxmind_local">MaxMind Local</SelectItem><SelectItem value="none">{t('admin.mapGeo.geo.providers.none')}</SelectItem></SelectContent>
                </Select></div>
              <div className="flex items-center justify-between gap-4"><Label>{t('admin.mapGeo.geo.allowCentroidFallback')}</Label>
                <Switch checked={draft.geo.allow_centroid_fallback} onCheckedChange={(v) => setField('geo', { allow_centroid_fallback: v })} /></div>
              <div className="space-y-2"><Label htmlFor="raw-ip-retention-days">{t('admin.mapGeo.geo.rawIpRetentionDays')}</Label>
                <Input id="raw-ip-retention-days" type="number" min={0} max={365} value={draft.geo.raw_ip_retention_days ?? ''}
                  aria-invalid={!retentionDaysValid}
                  onChange={(e) => setField('geo', { raw_ip_retention_days: e.target.value === '' ? null : Number(e.target.value) })} />
                <p className="text-xs text-muted-foreground">{t('admin.mapGeo.geo.rawIpRetentionHint')}</p></div>
              <div className="flex items-center justify-between gap-4">
                <div className="min-w-0"><Label>{t('admin.mapGeo.geo.autoEnrich')}</Label><p className="text-xs text-muted-foreground">{t('admin.mapGeo.geo.autoEnrichHint')}</p></div>
                <Switch checked={draft.geo.auto_enrich_on_session_create} onCheckedChange={(v) => setField('geo', { auto_enrich_on_session_create: v })} /></div>
              <div className="space-y-2"><Label>{t('admin.mapGeo.geo.cacheTtlSeconds')}</Label>
                <Input type="number" value={draft.geo.cache_ttl_seconds}
                  onChange={(e) => setField('geo', { cache_ttl_seconds: Number(e.target.value) })} /></div>
              <SectionFooter sections={['geo']} valid={retentionDaysValid} />
            </div>
          </AdminPanel>
        </TabsContent>

        {/* MAXMIND LOCAL */}
        <TabsContent value="maxmind" className="mt-4">
          <AdminPanel icon={Database} tone="info" title={t('admin.mapGeo.tabs.maxmind')} description={t('admin.mapGeo.maxmind.notice')}>
            <div className="space-y-5">
              <div className="flex items-center justify-between gap-4"><Label>{t('admin.mapGeo.maxmind.enabled')}</Label>
                <Switch checked={draft.maxmind_local.enabled} onCheckedChange={(v) => setField('maxmind_local', { enabled: v })} /></div>
              <div className="space-y-2"><Label>{t('admin.mapGeo.maxmind.dbPath')}</Label>
                <Input dir="ltr" value={draft.maxmind_local.db_path}
                  onChange={(e) => setField('maxmind_local', { db_path: e.target.value })} />
                <p className="text-xs text-muted-foreground">{t('admin.mapGeo.maxmind.dbPathHint')}</p></div>
              <div className="flex items-center justify-between gap-4"><Label>{t('admin.mapGeo.maxmind.autoReload')}</Label>
                <Switch checked={draft.maxmind_local.auto_reload} onCheckedChange={(v) => setField('maxmind_local', { auto_reload: v })} /></div>
              <p className="text-xs text-muted-foreground">{t('admin.mapGeo.runtime.sourceOfTruth')}</p>
              <MaxmindRuntimePanel health={health} t={t} />
              <SectionFooter sections={['maxmind_local']} />
            </div>
          </AdminPanel>
        </TabsContent>

        {/* UPDATES */}
        <TabsContent value="updates" className="mt-4">
          <AdminPanel icon={DownloadCloud} tone="violet" title={t('admin.mapGeo.tabs.updates')} description={t('admin.mapGeo.updates.runNowHint')}>
            <div className="space-y-5">
              <div className="space-y-2"><Label>{t('admin.mapGeo.updates.mode')}</Label>
                <Select value={draft.maxmind_update.mode} onValueChange={(v) => setField('maxmind_update', { mode: v as MapGeoSettings['maxmind_update']['mode'] })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="manual">{t('admin.mapGeo.updates.modeManual')}</SelectItem>
                    <SelectItem value="auto">{t('admin.mapGeo.updates.modeAuto')}</SelectItem>
                  </SelectContent>
                </Select></div>
              <div className="space-y-2"><Label>{t('admin.mapGeo.updates.accountId')}</Label>
                <Input value={draft.maxmind_update.account_id}
                  onChange={(e) => setField('maxmind_update', { account_id: e.target.value })} /></div>
              <div className="space-y-2"><Label>{t('admin.mapGeo.updates.licenseKey')}</Label>
                <Input type="password" value={draft.maxmind_update.license_key}
                  onChange={(e) => setField('maxmind_update', { license_key: e.target.value })} />
                <p className="text-xs text-muted-foreground">{t('admin.mapGeo.updates.licenseKeyHint')}</p></div>
              <div className="space-y-2"><Label>{t('admin.mapGeo.updates.editionId')}</Label>
                <Input value={draft.maxmind_update.edition_id}
                  onChange={(e) => setField('maxmind_update', { edition_id: e.target.value })} /></div>
              <div className="space-y-2"><Label htmlFor="geo-update-hours">{t('admin.mapGeo.updates.intervalHours')}</Label>
                <NumberInput id="geo-update-hours" min={MIN_UPDATE_HOURS} value={draft.maxmind_update.interval_hours}
                  onNumber={(n) => setField('maxmind_update', { interval_hours: n })} /></div>
              <MaxmindRuntimePanel health={health} t={t} />
              <Button variant="outline" onClick={async () => {
                  try {
                    const r = await mapGeoApi.runUpdate();
                    if (r.status === 'updated') toast.success(t('admin.mapGeo.runtime.updated'));
                    else if (r.status === 'skipped') toast.info(`${t('admin.mapGeo.runtime.skipped')}: ${r.reason ?? ''}`);
                    else toast.error(r.reason ?? t('admin.mapGeo.maxmind.statusFail'));
                    mapGeoApi.health().then(setHealth).catch(() => {});
                  } catch (e: unknown) { toast.error(errorMessage(e)); }
                }}>
                <PlayCircle className="h-4 w-4 me-2" />{t('admin.mapGeo.updates.runNow')}
              </Button>
              <SectionFooter sections={['maxmind_update']} />
            </div>
          </AdminPanel>
        </TabsContent>

        {/* TILES */}
        <TabsContent value="tiles" className="mt-4">
          <AdminPanel icon={Layers} tone="sky" title={t('admin.mapGeo.tabs.tiles')}>
            <div className="space-y-5">
              <div className="space-y-2">
                <Label>{t('admin.mapGeo.tiles.preset')}</Label>
                <Select
                  value={
                    TILE_PRESETS.find((p) => p.url === draft.tiles.url_template)?.id ?? 'custom'
                  }
                  onValueChange={(id) => {
                    if (id === 'custom') return;
                    const p = TILE_PRESETS.find((x) => x.id === id);
                    if (!p) return;
                    // Apply URL + attribution + safe maxZoom in one shot.
                    setField('tiles', {
                      url_template: p.url,
                      attribution: p.attribution,
                      max_zoom: Math.min(draft.tiles.max_zoom || p.maxZoom, p.maxZoom),
                    });
                  }}
                >
                  <SelectTrigger><SelectValue placeholder={t('admin.mapGeo.tiles.choosePreset')} /></SelectTrigger>
                  <SelectContent className="max-h-80">
                    <SelectItem value="custom">{t('admin.mapGeo.tiles.custom')}</SelectItem>
                    {TILE_PRESETS.map((p) => (
                      <SelectItem key={p.id} value={p.id}>{t(`admin.mapGeo.tiles.presets.${p.labelKey}` as TranslationKey)}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground">
                  {t('admin.mapGeo.tiles.presetHintBefore')} <strong>{t('admin.mapGeo.actions.save')}</strong>{t('admin.mapGeo.tiles.presetHintAfter')}
                </p>
              </div>
              <div className="space-y-2"><Label htmlFor="map-tile-url">{t('admin.mapGeo.tiles.urlTemplate')}</Label>
                <Input
                  id="map-tile-url"
                  dir="ltr"
                  aria-invalid={unknownPlaceholders.length > 0 || !!addressProblem}
                  value={draft.tiles.url_template}
                  onChange={(e) => setField('tiles', { url_template: e.target.value })}
                />
                {unknownPlaceholders.length > 0 && (
                  <p role="alert" className="text-xs text-destructive">{t('admin.mapGeo.tiles.unknownPlaceholder', { names: unknownPlaceholders.join(' ') })}</p>
                )}
                {!unknownPlaceholders.length && addressProblem && (
                  <p role="alert" className="text-xs text-destructive">{fieldProblemText(t, { code: addressProblem })}</p>
                )}
                <p className="text-xs text-muted-foreground">{t('admin.mapGeo.tiles.urlTemplateHint')}</p></div>
              <div className="space-y-2"><Label>{t('admin.mapGeo.tiles.attribution')}</Label>
                <Input
                  value={draft.tiles.attribution}
                  onChange={(e) => setField('tiles', { attribution: e.target.value })}
                /></div>
              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-2"><Label htmlFor="map-min-zoom">{t('admin.mapGeo.tiles.minZoom')}</Label>
                  <Input id="map-min-zoom" aria-invalid={zoomOrderWrong} type="number" value={draft.tiles.min_zoom}
                    onChange={(e) => setField('tiles', { min_zoom: Number(e.target.value) })} /></div>
                <div className="space-y-2"><Label htmlFor="map-max-zoom">{t('admin.mapGeo.tiles.maxZoom')}</Label>
                  <Input id="map-max-zoom" type="number" value={draft.tiles.max_zoom}
                    onChange={(e) => setField('tiles', { max_zoom: Number(e.target.value) })} /></div>
              </div>
              {zoomOrderWrong && <p role="alert" className="text-xs text-destructive">{fieldProblemText(t, { code: 'zoom_order' })}</p>}
              {/* Display + initial framing */}
              <div className="space-y-4 border-t pt-5">
                <div className="flex items-start gap-2">
                  <MapIcon className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
                  <div className="min-w-0">
                  <h3 className="text-sm font-semibold">{t('admin.mapGeo.display.title')}</h3>
                  <p className="text-xs text-muted-foreground">{t('admin.mapGeo.display.description')}</p>
                  </div>
                </div>
                <div className="flex items-center justify-between gap-4">
                  <div className="min-w-0">
                    <Label>{t('admin.mapGeo.display.fillViewport')}</Label>
                    <p className="text-xs text-muted-foreground">{t('admin.mapGeo.display.fillViewportHint')}</p>
                  </div>
                  <Switch
                    checked={draft.display.fill_viewport}
                    onCheckedChange={(v) => setField('display', { fill_viewport: v })}
                  />
                </div>
                <div className="space-y-2">
                  <Label>{t('admin.mapGeo.display.height')}</Label>
                  <Input
                    type="number" min={240} max={2000}
                    value={draft.display.height_px}
                    onChange={(e) => setField('display', { height_px: Number(e.target.value) })}
                    disabled={draft.display.fill_viewport}
                  />
                  <p className="text-xs text-muted-foreground">{t('admin.mapGeo.display.heightHint')}</p>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div className="space-y-2">
                    <Label htmlFor="map-default-lat">{t('admin.mapGeo.display.defaultLat')}</Label>
                    <NumberInput id="map-default-lat" min={-90} max={90} step={0.0001} value={draft.behavior.default_center_lat}
                      onNumber={(n) => setField('behavior', { default_center_lat: n })} />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="map-default-lng">{t('admin.mapGeo.display.defaultLng')}</Label>
                    <NumberInput id="map-default-lng" min={-180} max={180} step={0.0001} value={draft.behavior.default_center_lng}
                      onNumber={(n) => setField('behavior', { default_center_lng: n })} />
                  </div>
                  <div className="space-y-2">
                    <Label>{t('admin.mapGeo.display.defaultZoom')}</Label>
                    <Input type="number" min={0} max={22} value={draft.behavior.default_zoom}
                      onChange={(e) => setField('behavior', { default_zoom: Number(e.target.value) })} />
                  </div>
                </div>
                <div className="space-y-2">
                  <Label>{t('admin.mapGeo.display.quickPresets')}</Label>
                  <div className="flex flex-wrap gap-2">
                    {([
                      // Zoom values chosen so the whole region fits in a
                      // ~480px tall map without cropping borders.
                      { labelKey: 'turkey',  lat: 39.0,  lng: 35.0,   zoom: 5 },
                      { labelKey: 'iran',    lat: 32.4,  lng: 53.7,   zoom: 5 },
                      { labelKey: 'usa',     lat: 39.5,  lng: -98.35, zoom: 3 },
                      { labelKey: 'europe',  lat: 54.0,  lng: 15.0,   zoom: 3 },
                      { labelKey: 'world',   lat: 20.0,  lng: 0.0,    zoom: 2 },
                    ] as const).map((p) => (
                      <Button
                        key={p.labelKey}
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => setField('behavior', {
                          default_center_mode: 'fixed',
                          default_center_lat: p.lat,
                          default_center_lng: p.lng,
                          default_zoom: p.zoom,
                        })}
                      >
                        {t(`admin.mapGeo.display.presets.${p.labelKey}` as TranslationKey)}
                      </Button>
                    ))}
                  </div>
                  <p className="text-xs text-muted-foreground">{t('admin.mapGeo.display.quickPresetsHint')}</p>
                </div>
                <div className="space-y-2">
                  <Label>{t('admin.mapGeo.display.livePreview')}</Label>
                  <MapTilesPreview
                    tileUrl={draft.tiles.url_template}
                    attribution={draft.tiles.attribution}
                    minZoom={draft.tiles.min_zoom}
                    maxZoom={draft.tiles.max_zoom}
                    centerLat={draft.behavior.default_center_lat}
                    centerLng={draft.behavior.default_center_lng}
                    zoom={draft.behavior.default_zoom}
                    heightPx={draft.display.fill_viewport ? 480 : draft.display.height_px}
                  />
                  <p className="text-xs text-muted-foreground">{t('admin.mapGeo.display.previewHint')}</p>
                </div>
              </div>
              {health?.tiles && (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm text-muted-foreground">{t('admin.mapGeo.diagnostics.tilesHealth')}:</span>
                  <StatusPill tone={health.tiles.configured ? 'success' : 'danger'}>
                    {tilesHealthLabel(health.tiles.health_status)}
                  </StatusPill>
                </div>
              )}
              <SectionFooter sections={['tiles', 'display', 'behavior']} valid={!unknownPlaceholders.length && !addressProblem && !zoomOrderWrong} />
            </div>
          </AdminPanel>
        </TabsContent>

        {/* BEHAVIOR */}
        <TabsContent value="behavior" className="mt-4">
          <AdminPanel icon={SlidersHorizontal} tone="warning" title={t('admin.mapGeo.tabs.behavior')}>
            <div className="space-y-5">
              <div className="space-y-2"><Label>{t('admin.mapGeo.behavior.defaultZoom')}</Label>
                <Input type="number" value={draft.behavior.default_zoom}
                  onChange={(e) => setField('behavior', { default_zoom: Number(e.target.value) })} /></div>

              {/* Presence cadence — controls how fast new visitors appear */}
              <div className="space-y-4 border-t pt-5">
                <div className="flex items-start gap-2">
                  <Radio className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
                  <div className="min-w-0">
                  <h3 className="text-sm font-semibold">{t('admin.mapGeo.presence.title')}</h3>
                  <p className="text-xs text-muted-foreground">{t('admin.mapGeo.presence.description')}</p>
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div className="space-y-2">
                    <Label>{t('admin.mapGeo.presence.liveRefresh')}</Label>
                    <Input
                      type="number" min={2000} step={1000}
                      value={draft.presence?.live_refresh_ms ?? 5000}
                      onChange={(e) => setField('presence', { live_refresh_ms: Number(e.target.value) })}
                    />
                    <p className="text-[11px] text-muted-foreground">{t('admin.mapGeo.presence.liveRefreshHint')}</p>
                  </div>
                  <div className="space-y-2">
                    <Label>{t('admin.mapGeo.presence.heartbeat')}</Label>
                    <Input
                      type="number" min={5000} step={1000}
                      value={draft.presence?.heartbeat_interval_ms ?? 15000}
                      onChange={(e) => setField('presence', { heartbeat_interval_ms: Number(e.target.value) })}
                    />
                    <p className="text-[11px] text-muted-foreground">{t('admin.mapGeo.presence.heartbeatHint')}</p>
                  </div>
                  <div className="space-y-2">
                    <Label>{t('admin.mapGeo.presence.staleAfter')}</Label>
                    <Input
                      type="number" min={15000} step={5000}
                      value={draft.presence?.stale_after_ms ?? 60000}
                      onChange={(e) => setField('presence', { stale_after_ms: Number(e.target.value) })}
                    />
                    <p className="text-[11px] text-muted-foreground">{t('admin.mapGeo.presence.staleAfterHint')}</p>
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  {([
                    { labelKey: 'snappy', refresh: 3000, hb: 10000, stale: 45000 },
                    { labelKey: 'balanced', refresh: 5000, hb: 15000, stale: 60000 },
                    { labelKey: 'economy', refresh: 10000, hb: 30000, stale: 120000 },
                  ] as const).map((p) => (
                    <Button
                      key={p.labelKey}
                      type="button" size="sm" variant="outline"
                      onClick={() => setField('presence', {
                        live_refresh_ms: p.refresh,
                        heartbeat_interval_ms: p.hb,
                        stale_after_ms: p.stale,
                      })}
                    >
                      {t(`admin.mapGeo.presence.presets.${p.labelKey}` as TranslationKey)}
                    </Button>
                  ))}
                </div>
              </div>

              <SectionFooter sections={['behavior', 'presence']} />
            </div>
          </AdminPanel>
        </TabsContent>

        {/* DIAGNOSTICS */}
        <TabsContent value="diagnostics" className="mt-4">
          <AdminPanel icon={Stethoscope} tone="neutral" title={t('admin.mapGeo.tabs.diagnostics')}>
            <div className="space-y-5">
              <div className="space-y-2"><Label>{t('admin.mapGeo.diagnostics.testIp')}</Label>
                <div className="flex gap-2">
                  <Input dir="ltr" className="min-w-0" value={testIp} onChange={(e) => setTestIp(e.target.value)} placeholder="8.8.8.8" />
                  <Button className="shrink-0" onClick={async () => { try { setTestResult(await mapGeoApi.testResolve(testIp)); } catch (e: unknown) { toast.error(errorMessage(e)); } }}>
                    <Search className="h-4 w-4 me-2" />{t('admin.mapGeo.diagnostics.resolve')}
                  </Button>
                </div></div>
              {Boolean(testResult) && (
                <pre dir="ltr" className="max-h-96 overflow-auto rounded-lg border bg-muted/40 p-3 text-xs">{JSON.stringify(testResult, null, 2)}</pre>
              )}
              <div className="flex flex-wrap gap-2 border-t pt-4">
                <Button variant="outline" onClick={load}><RefreshCw className="h-4 w-4 me-2" />{t('adminPages.aiMapSeo.map.refresh')}</Button>
                <Button variant="outline" onClick={async () => { try { const r = await mapGeoApi.purgeCache(); toast.success(t('admin.mapGeo.diagnostics.purged', { count: r.purged })); } catch (e: unknown) { toast.error(errorMessage(e)); } }}>
                  <Trash2 className="h-4 w-4 me-2" />{t('admin.mapGeo.diagnostics.purgeCache')}
                </Button>
              </div>
            </div>
          </AdminPanel>
        </TabsContent>
      </Tabs>

      {saving && <div className="fixed bottom-4 end-4 z-50 bg-card border rounded-lg px-3 py-2 shadow-lg flex items-center gap-2 text-sm"><Loader2 className="h-4 w-4 animate-spin" />{t('admin.mapGeo.actions.saving')}</div>}
    </div>
  );
}
