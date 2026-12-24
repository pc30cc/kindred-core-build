import { useState, useCallback, useMemo, useEffect, useRef } from 'react';
import {
  Activity, CheckCircle, AlertTriangle, XCircle, RefreshCw, Search,
  BarChart3, Video, ArrowRight, LayoutGrid, History, ChevronRight, Plug, Boxes,
} from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ScrollArea } from '@/components/ui/scroll-area';
import {
  Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import { AdminPageHeader, AdminPanel, StatTile, StatusPill, ToolbarSearch, type Tone } from '@/components/admin/AdminUi';
import { cn } from '@/lib/utils';
import {
  useProviderSummary, PROVIDER_TYPE_KEYS, providerRegistry, getFallbackLog,
  type ProviderTypeKey, type ProviderHealth,
} from '@/providers';
import { PROVIDER_SCHEMAS, getSchemaForEdition } from '@/features/providers/schemas';
import { useEdition } from '@/hooks/useEdition';
import { useRevealInScrollArea } from '@/hooks/useRevealInScrollArea';
import { PROVIDER_STATES_KEY, useProviderStates, type ProviderTypeState } from '@/features/providers/useProviderStates';
import { ProviderIcon } from '@/features/providers/ProviderIcon';
import { AdminProviderWorkspace, ProviderPanelHeader } from '@/features/providers/AdminProviderWorkspace';
import { AdminSmsProviderPanel } from '@/features/providers/AdminSmsProviderCard';
import { AdminEmailProvidersPanel } from '@/features/providers/AdminEmailProvidersPanel';
import { AdminStorageProvidersPanel } from '@/features/providers/AdminStorageProvidersPanel';
import AdminAiModelsPanel from '@/features/aiModels/AdminAiModelsPanel';
import { AdminRealtimeCard } from '@/features/providers/AdminRealtimeCard';
import { AdminAuthStatusCard } from '@/features/providers/AdminAuthStatusCard';
import { PrivacyExportStorageCard } from '@/features/providers/PrivacyExportStorageCard';
import { VisitorIntelligenceSection } from '@/features/providers/VisitorIntelligenceSection';
import { useIsMutating, useQueryClient } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import { useI18n } from '@/i18n';

type PanelKey = ProviderTypeKey | 'overview' | 'calls' | 'fallback';

const GROUPS: { key: string; types: ProviderTypeKey[] }[] = [
  { key: 'core', types: ['auth', 'database', 'realtime'] },
  { key: 'communication', types: ['email', 'sms', 'notification'] },
  { key: 'infrastructure', types: ['storage', 'cache', 'cdn', 'search'] },
  { key: 'business', types: ['ai', 'billing', 'feature_flag', 'widget', 'captcha'] },
  { key: 'visitor', types: ['geo_enrichment', 'map_tiles'] },
];

/**
 * Provider types that ship a purpose-built panel instead of the generic
 * vendor workspace (server-only credentials, non-switchable runtimes).
 */
const CUSTOM_PANELS: Partial<Record<ProviderTypeKey, React.ComponentType<{ onChanged?: () => void }>>> = {
  auth: AdminAuthStatusCard,
  realtime: AdminRealtimeCard,
  sms: AdminSmsProviderPanel,
  // Email credentials are server-only, the platform's mail has two slots
  // (every mail, and optionally the notification mails), and a vendor can be
  // saved only when the server has an adapter for it.
  email: AdminEmailProvidersPanel,
  // Storage runs several vendors at once (primary + mirrors), so it has its
  // own pool panel instead of the single-default vendor workspace.
  storage: AdminStorageProvidersPanel,
  // AI runs several vendors at once, each key encrypted on the server, a
  // catalog of models with prices and an ordered failover chain
  // (docs/operations/AI_MODELS.md).
  ai: AdminAiModelsPanel,
};

/** Type-specific sections appended to the workspace Overview tab. */
function ProviderExtras({ type }: { type: ProviderTypeKey }) {
  if (type === 'storage') return <PrivacyExportStorageCard />;
  if (type === 'geo_enrichment' || type === 'map_tiles') return <VisitorIntelligenceSection />;
  return null;
}

const STATE_TONE: Record<ProviderTypeState, Tone> = { configured: 'success', fallback: 'warning', none: 'neutral' };
const STATE_DOT: Record<ProviderTypeState, string> = { configured: 'bg-emerald-500', fallback: 'bg-amber-400', none: 'bg-border' };
const STATE_TILE: Record<ProviderTypeState, string> = {
  configured: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400',
  fallback: 'bg-amber-500/10 text-amber-600 dark:text-amber-400',
  none: 'bg-muted text-muted-foreground',
};

/**
 * One entry of the desktop sidebar. Declared outside the page so a re-render
 * keeps its buttons, and with them the keyboard focus.
 */
function NavButton({
  active, onClick, icon, label, badge, dot, dotTitle, rtl,
}: {
  active: boolean;
  onClick: () => void;
  icon: React.ReactNode;
  label: string;
  badge?: string;
  /** Configuration state of a provider type, shown as a status dot. */
  dot?: ProviderTypeState;
  /** The dot's tooltip: the state in words. */
  dotTitle?: string;
  rtl: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={active ? 'page' : undefined}
      className={cn(
        'w-full flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm transition-colors text-start',
        active
          ? 'bg-primary/10 text-primary font-medium'
          : 'text-muted-foreground hover:bg-muted hover:text-foreground',
      )}
    >
      <span className="shrink-0">{icon}</span>
      {/* A long name is cut; its title still gives it whole. */}
      <span className="flex-1 truncate" title={label}>{label}</span>
      {dot && (
        <span title={dotTitle} className={cn('h-1.5 w-1.5 rounded-full shrink-0', STATE_DOT[dot])} />
      )}
      {badge && (
        <Badge variant="secondary" className="h-5 px-1.5 text-[10px] font-normal">{badge}</Badge>
      )}
      <ChevronRight className={cn('h-3.5 w-3.5 shrink-0 opacity-40', rtl && 'rotate-180')} />
    </button>
  );
}

export default function AdminProvidersPage() {
  const { t, dir } = useI18n();
  const rtl = dir === 'rtl';
  const summary = useProviderSummary();
  const providerStates = useProviderStates();
  // Vendor counts and search follow the edition (no Iranian vendor in International).
  const { edition } = useEdition();
  const [searchQuery, setSearchQuery] = useState('');
  // Deep link: ?type=<provider type>&provider=<vendor> opens that type with
  // the vendor selected (Finance → Gateways links here). Unknown values are ignored.
  const [searchParams] = useSearchParams();
  const linkedType = searchParams.get('type');
  const linkedVendor = searchParams.get('provider');
  const [panel, setPanel] = useState<PanelKey>(() => (
    linkedType && (PROVIDER_TYPE_KEYS as readonly string[]).includes(linkedType)
      ? linkedType as ProviderTypeKey
      : 'overview'
  ));
  const [healthOverview, setHealthOverview] = useState<Record<string, Record<string, ProviderHealth>>>({});
  const [checkingAll, setCheckingAll] = useState(false);
  const fallbackLog = getFallbackLog();

  const typeLabel = useCallback((type: ProviderTypeKey) => {
    const key = `adminProviders.types.${type}.label`;
    const val = t(key as never);
    return val === key ? (PROVIDER_SCHEMAS[type]?.label ?? type) : val;
  }, [t]);

  const typeDesc = useCallback((type: ProviderTypeKey) => {
    const key = `adminProviders.types.${type}.desc`;
    const val = t(key as never);
    return val === key ? (PROVIDER_SCHEMAS[type]?.description ?? '') : val;
  }, [t]);

  const withEffective = PROVIDER_TYPE_KEYS.filter((type) => providerStates.stateOf(type)?.serving).length;
  const totalRegistered = Object.values(summary).reduce((sum, s) => sum + s.registered.filter((name) => name !== 'stub').length, 0);
  const totalVendors = PROVIDER_TYPE_KEYS.reduce((sum, type) => sum + (getSchemaForEdition(type, edition)?.vendors.length ?? 0), 0);

  const matches = useCallback((type: ProviderTypeKey) => {
    if (!searchQuery.trim()) return true;
    const q = searchQuery.trim().toLowerCase();
    const schema = getSchemaForEdition(type, edition);
    return (
      type.includes(q) ||
      typeLabel(type).toLowerCase().includes(q) ||
      typeDesc(type).toLowerCase().includes(q) ||
      (schema?.label.toLowerCase().includes(q) ?? false) ||
      (schema?.vendors.some((v) => v.label.toLowerCase().includes(q) || v.name.includes(q)) ?? false)
    );
  }, [searchQuery, typeLabel, typeDesc, edition]);

  const visibleGroups = useMemo(
    () =>
      GROUPS.map((g) => ({
        ...g,
        types: g.types.filter(
          (t2) => (PROVIDER_TYPE_KEYS as readonly string[]).includes(t2) && matches(t2),
        ),
      })).filter((g) => g.types.length > 0),
    [matches],
  );

  const checkAllProviders = useCallback(async () => {
    setCheckingAll(true);
    const results: Record<string, Record<string, ProviderHealth>> = {};
    await Promise.all(
      PROVIDER_TYPE_KEYS.map(async (type) => {
        results[type] = await providerRegistry.checkAllHealth(type);
      }),
    );
    setHealthOverview(results);
    setCheckingAll(false);
  }, []);

  const healthCounts = { healthy: 0, degraded: 0, down: 0, unknown: 0 };
  for (const typeHealth of Object.values(healthOverview)) {
    for (const h of Object.values(typeHealth)) healthCounts[h]++;
  }

  const stateOf = (type: ProviderTypeKey) => providerStates.stateOf(type)?.state;
  const stateLabel = (state: ProviderTypeState | undefined) => (state ? t(`adminProviders.status.${state}` as never) : undefined);

  /** The worst health of a type's vendors after "Check all health", as a pill. */
  const healthPill = (type: ProviderTypeKey) => {
    const marks = Object.values(healthOverview[type] ?? {});
    if (marks.length === 0) return null;
    const count = (h: ProviderHealth) => marks.filter((m) => m === h).length;
    if (count('down') > 0) return <StatusPill tone="danger" icon={XCircle}>{count('down')} {t('adminProviders.health.down')}</StatusPill>;
    if (count('degraded') > 0) return <StatusPill tone="warning" icon={AlertTriangle}>{count('degraded')} {t('adminProviders.health.degraded')}</StatusPill>;
    if (count('healthy') > 0) return <StatusPill tone="success" icon={CheckCircle}>{count('healthy')} {t('adminProviders.health.healthy')}</StatusPill>;
    return null;
  };

  // A save in a panel, or leaving one, may have changed what serves a type.
  const qc = useQueryClient();
  const saving = useIsMutating();
  useEffect(() => {
    if (!saving) void qc.invalidateQueries({ queryKey: PROVIDER_STATES_KEY });
  }, [saving, panel, qc]);

  // Opening another panel from far down the page (an overview card, the
  // phone's picker) brings its top into sight.
  const panelRef = useRef<HTMLDivElement>(null);
  const shownPanel = useRef(panel);
  useEffect(() => {
    if (shownPanel.current === panel) return;
    shownPanel.current = panel;
    const el = panelRef.current;
    if (!el) return;
    // The page scrolls inside .admin-main, under the top bar: a top above its edge is out of sight.
    const edge = el.closest('.admin-main')?.getBoundingClientRect().top ?? 0;
    if (el.getBoundingClientRect().top < edge) el.scrollIntoView?.({ block: 'start' });
  }, [panel]);

  // The side list scrolls on short screens: a type opened from a link (?type=ai) is shown in it.
  const navRef = useRef<HTMLDivElement>(null);
  useRevealInScrollArea(navRef, '[aria-current="page"]', panel);

  const allGroups = GROUPS.map((g) => ({
    ...g,
    types: g.types.filter((type) => (PROVIDER_TYPE_KEYS as readonly string[]).includes(type)),
  })).filter((g) => g.types.length > 0);

  const activeType = (PROVIDER_TYPE_KEYS as readonly string[]).includes(panel as string)
    ? (panel as ProviderTypeKey)
    : null;

  return (
    <div className="space-y-6" dir={dir}>
      <AdminPageHeader
        icon={Plug}
        title={t('adminProviders.title')}
        description={t('adminProviders.subtitle')}
        actions={
          <Button variant="outline" onClick={checkAllProviders} disabled={checkingAll} className="w-full sm:w-auto">
            <RefreshCw className={cn('h-4 w-4 me-2', checkingAll && 'animate-spin')} />
            {checkingAll ? t('adminProviders.checking') : t('adminProviders.checkAll')}
          </Button>
        }
      />

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile icon={Activity} tone="info" label={t('adminProviders.stats.configured')} value={`${providerStates.configured ?? '–'}/${providerStates.total}`} />
        <StatTile icon={CheckCircle} tone="success" label={t('adminProviders.stats.active')} value={providerStates.query.data ? String(withEffective) : '–'} />
        <StatTile icon={BarChart3} tone="violet" label={t('adminProviders.stats.registered')} value={String(totalRegistered)} />
        <StatTile icon={Boxes} tone="sky" label={t('adminProviders.stats.vendors')} value={String(totalVendors)} />
      </div>

      {Object.keys(healthOverview).length > 0 && (
        <Card className="shadow-sm">
          <CardContent className="flex flex-wrap items-center gap-2 p-3 sm:px-4">
            <span className="me-1 text-xs font-medium text-muted-foreground">{t('adminProviders.health.summary')}</span>
            {healthCounts.healthy > 0 && (
              <StatusPill tone="success" icon={CheckCircle}>{healthCounts.healthy} {t('adminProviders.health.healthy')}</StatusPill>
            )}
            {healthCounts.degraded > 0 && (
              <StatusPill tone="warning" icon={AlertTriangle}>{healthCounts.degraded} {t('adminProviders.health.degraded')}</StatusPill>
            )}
            {healthCounts.down > 0 && (
              <StatusPill tone="danger" icon={XCircle}>{healthCounts.down} {t('adminProviders.health.down')}</StatusPill>
            )}
            {healthCounts.unknown > 0 && (
              <StatusPill tone="neutral">{healthCounts.unknown} {t('adminProviders.health.unknown')}</StatusPill>
            )}
          </CardContent>
        </Card>
      )}

      <div className="grid gap-5 lg:grid-cols-[260px_minmax(0,1fr)]">
        {/* Sidebar (desktop) */}
        <Card className="hidden h-fit shadow-sm lg:sticky lg:top-4 lg:block">
          <CardContent className="p-3 space-y-3">
            <ToolbarSearch
              icon={Search}
              placeholder={t('adminProviders.search')}
              aria-label={t('adminProviders.search')}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="min-w-0 sm:min-w-0"
            />

            <ScrollArea
              ref={navRef}
              className="max-h-[calc(100vh-14rem)] pe-1 [&>[data-radix-scroll-area-viewport]>div]:!block [&>[data-radix-scroll-area-viewport]]:max-h-[inherit]"
            >
              <div className="space-y-4">
                <div className="space-y-1">
                  <NavButton
                    active={panel === 'overview'}
                    onClick={() => setPanel('overview')}
                    icon={<LayoutGrid className="h-4 w-4" />}
                    label={t('adminProviders.tabs.overview')}
                    rtl={rtl}
                  />
                  <NavButton
                    active={panel === 'calls'}
                    onClick={() => setPanel('calls')}
                    icon={<Video className="h-4 w-4" />}
                    label={t('adminProviders.tabs.calls')}
                    rtl={rtl}
                  />
                  {fallbackLog.length > 0 && (
                    <NavButton
                      active={panel === 'fallback'}
                      onClick={() => setPanel('fallback')}
                      icon={<History className="h-4 w-4" />}
                      label={t('adminProviders.tabs.fallback')}
                      badge={String(fallbackLog.length)}
                      rtl={rtl}
                    />
                  )}
                </div>

                {visibleGroups.map((group) => (
                  <div key={group.key} className="space-y-1">
                    <p className="px-3 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground/70">
                      {t(`adminProviders.groups.${group.key}` as never)}
                    </p>
                    {group.types.map((type) => (
                      <NavButton
                        key={type}
                        active={panel === type}
                        onClick={() => setPanel(type)}
                        icon={<ProviderIcon iconName={PROVIDER_SCHEMAS[type]?.icon ?? 'Shield'} className="h-4 w-4" />}
                        label={typeLabel(type)}
                        dot={stateOf(type)}
                        dotTitle={stateLabel(stateOf(type))}
                        rtl={rtl}
                      />
                    ))}
                  </div>
                ))}

                {visibleGroups.length === 0 && (
                  <p className="px-3 py-6 text-xs text-center text-muted-foreground">
                    {t('adminProviders.noResults')}
                  </p>
                )}
              </div>
            </ScrollArea>
          </CardContent>
        </Card>

        {/* Phone and tablet: one picker in place of the sidebar's long list */}
        <div className="lg:hidden">
          <Select value={panel} onValueChange={(v) => setPanel(v as PanelKey)}>
            <SelectTrigger className="h-11 bg-card text-sm font-medium shadow-sm" aria-label={t('adminProviders.title')}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="max-h-[min(65vh,var(--radix-select-content-available-height))]">
              <SelectItem value="overview">
                <span className="flex items-center gap-2"><LayoutGrid className="h-4 w-4 shrink-0" />{t('adminProviders.tabs.overview')}</span>
              </SelectItem>
              <SelectItem value="calls">
                <span className="flex items-center gap-2"><Video className="h-4 w-4 shrink-0" />{t('adminProviders.tabs.calls')}</span>
              </SelectItem>
              {fallbackLog.length > 0 && (
                <SelectItem value="fallback">
                  <span className="flex items-center gap-2"><History className="h-4 w-4 shrink-0" />{t('adminProviders.tabs.fallback')}</span>
                </SelectItem>
              )}
              {allGroups.map((group) => (
                <SelectGroup key={group.key}>
                  <SelectLabel className="text-[11px] font-semibold text-muted-foreground">
                    {t(`adminProviders.groups.${group.key}` as never)}
                  </SelectLabel>
                  {group.types.map((type) => (
                    <SelectItem key={type} value={type}>
                      <span className="flex items-center gap-2">
                        <ProviderIcon iconName={PROVIDER_SCHEMAS[type]?.icon ?? 'Shield'} className="h-4 w-4 shrink-0" />
                        {typeLabel(type)}
                        <span title={stateLabel(stateOf(type))} className={cn('h-1.5 w-1.5 shrink-0 rounded-full', STATE_DOT[stateOf(type) ?? 'none'])} />
                      </span>
                    </SelectItem>
                  ))}
                </SelectGroup>
              ))}
            </SelectContent>
          </Select>
        </div>

        {/* Panel */}
        <div ref={panelRef} className="min-w-0 scroll-mt-24 space-y-4">
          {panel === 'overview' && (
            <div className="space-y-6">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
                <div className="min-w-0">
                  <h2 className="text-lg font-semibold text-foreground">{t('adminProviders.overview.title')}</h2>
                  <p className="mt-0.5 text-sm text-muted-foreground">{t('adminProviders.overview.subtitle')}</p>
                </div>
                {/* The sidebar's search, on phones and tablets: it filters the cards. */}
                <ToolbarSearch
                  icon={Search}
                  placeholder={t('adminProviders.search')}
                  aria-label={t('adminProviders.search')}
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="sm:max-w-xs lg:hidden"
                />
              </div>
              {visibleGroups.length === 0 && (
                <p className="rounded-xl border border-dashed py-10 text-center text-sm text-muted-foreground">
                  {t('adminProviders.noResults')}
                </p>
              )}
              {visibleGroups.map((group) => (
                <section key={group.key} className="space-y-2.5">
                  <h3 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                    {t(`adminProviders.groups.${group.key}` as never)}
                    <span className="rounded-full bg-muted px-1.5 py-0.5 text-[10px] font-medium normal-case tracking-normal">{group.types.length}</span>
                  </h3>
                  <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                    {group.types.map((type) => {
                      const effective = providerStates.stateOf(type)?.serving ?? null;
                      const state = stateOf(type);
                      return (
                        <button
                          key={type}
                          type="button"
                          onClick={() => setPanel(type)}
                          className="group flex min-w-0 flex-col rounded-xl border bg-card p-4 text-start shadow-sm transition-all hover:border-primary/40 hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          <div className="flex w-full items-center gap-3">
                            <div className={cn('flex h-10 w-10 shrink-0 items-center justify-center rounded-xl', STATE_TILE[state ?? 'none'])}>
                              <ProviderIcon iconName={PROVIDER_SCHEMAS[type]?.icon ?? 'Shield'} className="h-5 w-5" />
                            </div>
                            <div className="min-w-0 flex-1">
                              <p className="truncate text-sm font-semibold text-foreground">{typeLabel(type)}</p>
                              <p className="truncate text-xs text-muted-foreground">
                                {effective ? <span dir="ltr">{effective}</span> : state ? t('adminProviders.status.none') : '…'}
                              </p>
                            </div>
                            <ChevronRight className={cn('h-4 w-4 shrink-0 text-muted-foreground/40 transition-colors group-hover:text-primary', rtl && 'rotate-180')} />
                          </div>
                          <p className="mt-3 line-clamp-2 text-xs leading-relaxed text-muted-foreground">
                            {typeDesc(type)}
                          </p>
                          <div className="mt-3 flex flex-wrap items-center gap-1.5">
                            {state && <StatusPill tone={STATE_TONE[state]}>{stateLabel(state)}</StatusPill>}
                            <Badge variant="secondary" className="h-6 rounded-full text-[11px] font-normal">
                              {getSchemaForEdition(type, edition)?.vendors.length ?? 0} {t('adminProviders.status.vendorsShort')}
                            </Badge>
                            {healthPill(type)}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </section>
              ))}
            </div>
          )}

          {activeType && (() => {
            const CustomPanel = CUSTOM_PANELS[activeType];
            if (CustomPanel) {
              return (
                <div className="space-y-4">
                  <ProviderPanelHeader type={activeType} />
                  {/* A panel that saves outside a mutation says so itself. */}
                  <CustomPanel onChanged={() => void qc.invalidateQueries({ queryKey: PROVIDER_STATES_KEY })} />
                  <ProviderExtras type={activeType} />
                </div>
              );
            }
            return (
              <AdminProviderWorkspace
                key={activeType}
                type={activeType}
                initialVendor={activeType === linkedType ? linkedVendor : null}
                extra={<ProviderExtras type={activeType} />}
              />
            );
          })()}

          {panel === 'calls' && (
            <AdminPanel icon={Video} title={t('adminProviders.calls.title')} description={t('adminProviders.calls.desc')}>
              <Button asChild>
                <Link to="/admin/voice-video" className="gap-1.5">
                  {t('adminProviders.calls.cta')}
                  <ArrowRight className={cn('h-4 w-4', rtl && 'rotate-180')} />
                </Link>
              </Button>
            </AdminPanel>
          )}

          {panel === 'fallback' && (
            <AdminPanel icon={History} tone="warning" title={t('adminProviders.fallback.title')}>
              {fallbackLog.length === 0 ? (
                <p className="py-4 text-center text-xs text-muted-foreground">{t('adminProviders.fallback.empty')}</p>
              ) : (
                <div className="max-h-96 space-y-2 overflow-y-auto">
                  {fallbackLog.slice().reverse().map((entry, i) => (
                    <div key={i} className="flex items-center justify-between gap-2 rounded-lg border p-2.5 text-xs">
                      <div className="flex min-w-0 items-center gap-2">
                        <Badge variant="outline" className="text-[10px]">{entry.type}</Badge>
                        <span className="truncate text-destructive line-through">{entry.failedProvider}</span>
                        <span className="text-muted-foreground">→</span>
                        <span className="truncate font-medium text-foreground">{entry.fallbackProvider}</span>
                      </div>
                      <span className="shrink-0 text-muted-foreground">
                        {new Date(entry.timestamp).toLocaleTimeString()}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </AdminPanel>
          )}
        </div>
      </div>
    </div>
  );
}
