// ============================================
// VISITOR INTELLIGENCE SECTION
//
// Visibility & guidance layer for Geo Enrichment + Map Tiles providers.
// Does NOT duplicate provider configuration — it surfaces the active geo
// vendor (self-hosted / cloud / built-in, or the centroid fallback), says
// where the map's tiles come from, and shows the recommended self-host vs
// simple combinations.
//
// The actual "Configure" buttons remain on the underlying AdminProviderCard
// instances rendered alongside this section.
// ============================================

import { useQuery } from '@tanstack/react-query';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { MapPin, Map as MapIcon, ShieldCheck, Cloud, Server, Power, AlertTriangle, CheckCircle2 } from 'lucide-react';
import { getGlobalDefaultProvider } from '@/providers';
import { useI18n } from '@/i18n';
import { getVendorSchema } from './schemas';
import { SettingsUnread } from './SettingsUnread';

type Deployment = 'selfhosted' | 'external' | 'builtin' | 'disabled' | 'unknown';

function deploymentBadge(d: Deployment) {
  switch (d) {
    case 'selfhosted':
      return (
        <Badge className="bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border-emerald-500/30 text-[10px] h-5">
          <Server className="h-3 w-3 me-1" /> Self-hosted
        </Badge>
      );
    case 'external':
      return (
        <Badge className="bg-sky-500/15 text-sky-700 dark:text-sky-400 border-sky-500/30 text-[10px] h-5">
          <Cloud className="h-3 w-3 me-1" /> Cloud / External
        </Badge>
      );
    case 'builtin':
      return (
        <Badge className="bg-muted text-muted-foreground border-border text-[10px] h-5">
          <ShieldCheck className="h-3 w-3 me-1" /> Built-in
        </Badge>
      );
    case 'disabled':
      return (
        <Badge className="bg-amber-500/15 text-amber-700 dark:text-amber-400 border-amber-500/30 text-[10px] h-5">
          <Power className="h-3 w-3 me-1" /> Disabled
        </Badge>
      );
    default:
      return null;
  }
}

function StatusRow({
  icon: Icon,
  title,
  vendorName,
  vendorLabel,
  deployment,
  fallbackReason,
}: {
  icon: typeof MapPin;
  title: string;
  vendorName: string;
  vendorLabel: string;
  deployment: Deployment;
  fallbackReason?: string;
}) {
  return (
    <div className="flex items-start gap-3 p-3 rounded-md border border-border bg-muted/20">
      <div className="p-1.5 rounded-md bg-muted">
        <Icon className="h-4 w-4 text-muted-foreground" />
      </div>
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-xs font-semibold text-foreground">{title}</span>
          {deploymentBadge(deployment)}
        </div>
        <div className="mt-1 text-[12px] text-foreground truncate">
          <span className="text-muted-foreground">Active:</span>{' '}
          <span className="font-medium">{vendorLabel}</span>{' '}
          <span className="text-muted-foreground text-[10px]">({vendorName})</span>
        </div>
        {fallbackReason && (
          <div className="mt-1.5 flex items-center gap-1 text-[11px] text-amber-700 dark:text-amber-400">
            <AlertTriangle className="h-3 w-3" />
            {fallbackReason}
          </div>
        )}
      </div>
    </div>
  );
}

function ComboCard({
  title,
  geo,
  map,
  recommended,
}: {
  title: string;
  geo: string;
  map: string;
  recommended?: boolean;
}) {
  return (
    <div
      className={`p-3 rounded-md border ${
        recommended ? 'border-emerald-500/30 bg-emerald-500/5' : 'border-border bg-muted/10'
      }`}
    >
      <div className="flex items-center justify-between mb-1.5">
        <span className="text-xs font-semibold text-foreground">{title}</span>
        {recommended && (
          <Badge className="bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border-emerald-500/30 text-[9px] h-4">
            <CheckCircle2 className="h-3 w-3 me-1" /> Recommended
          </Badge>
        )}
      </div>
      <div className="space-y-1 text-[11px]">
        <div className="flex items-center gap-1.5">
          <MapPin className="h-3 w-3 text-muted-foreground" />
          <span className="text-muted-foreground">Geo:</span>
          <span className="text-foreground font-medium">{geo}</span>
        </div>
        <div className="flex items-center gap-1.5">
          <MapIcon className="h-3 w-3 text-muted-foreground" />
          <span className="text-muted-foreground">Tiles:</span>
          <span className="text-foreground font-medium">{map}</span>
        </div>
      </div>
    </div>
  );
}

export function VisitorIntelligenceSection() {
  const { t } = useI18n();
  const { data: geoCfg, isError, isFetching, refetch } = useQuery({
    queryKey: ['global-provider', 'geo_enrichment'],
    queryFn: () => getGlobalDefaultProvider('geo_enrichment'),
  });
  if (geoCfg === undefined) {
    return <SettingsUnread failed={isError} retrying={isFetching} onRetry={() => void refetch()} />;
  }

  // Geo: when nothing is set, system uses centroid fallback automatically.
  const geoVendorName = geoCfg?.provider_name ?? 'centroid';
  const geoSchema = getVendorSchema('geo_enrichment', geoVendorName);
  const geoDeployment: Deployment =
    (geoSchema?.deployment as Deployment) ??
    (geoVendorName === 'centroid' ? 'builtin' : 'unknown');
  const geoLabel = geoSchema?.label ?? geoVendorName;
  const geoFallback =
    geoVendorName === 'maxmind_local'
      ? 'MaxMind Local is platform infrastructure — its database path, reload and auto-update are owned by Super Admin → Map & Geo. Fields set here are ignored by the runtime.'
      : geoVendorName === 'centroid' || geoVendorName === 'none'
        ? 'Using centroid fallback — country-level precision only. Enable MaxMind Local in Super Admin → Map & Geo for city-level self-hosted accuracy.'
        : 'External provider — only consulted when MaxMind Local (Map & Geo) returns no result.';

  return (
    <Card className="bg-card border-border">
      <CardHeader className="pb-3">
        <CardTitle className="text-sm text-foreground flex items-center gap-2">
          <MapPin className="h-4 w-4 text-admin-accent" />
          Visitor Intelligence — Geo &amp; Map
        </CardTitle>
        <p className="text-[11px] text-muted-foreground mt-1">
          Visibility layer for the Geo Enrichment + Map Tiles providers powering the Visitors module.
          Configuration lives in the cards below.
        </p>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid gap-2 md:grid-cols-2">
          <StatusRow
            icon={MapPin}
            title="Geo Enrichment"
            vendorName={geoVendorName}
            vendorLabel={geoLabel}
            deployment={geoDeployment}
            fallbackReason={geoFallback}
          />
          <StatusRow
            icon={MapIcon}
            title="Map Tiles"
            vendorName="map-geo"
            // The visitor map takes its tiles from Map & Geo's tile URL
            // (server/services/maptiles), never from a platform-wide vendor
            // saved in this section, so no saved vendor is called active here.
            vendorLabel={t('adminProviders.mapTilesSource.label')}
            deployment="unknown"
            fallbackReason={t('adminProviders.mapTilesSource.note')}
          />
        </div>

        <div className="space-y-2">
          <h4 className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wide">
            Recommended Combinations
          </h4>
          <div className="grid gap-2 md:grid-cols-3">
            <ComboCard
              title="Simple install"
              geo="Centroid (built-in)"
              map="OpenStreetMap (public)"
            />
            <ComboCard
              title="Production self-host"
              geo="MaxMind Local DB"
              map="TileServer GL / OpenMapTiles"
              recommended
            />
            <ComboCard
              title="Cloud / managed"
              geo="IPinfo or ipgeolocation"
              map="MapTiler / Mapbox"
            />
          </div>
        </div>

        <div className="text-[11px] text-muted-foreground border-t border-border pt-2 leading-relaxed">
          <strong className="text-foreground">Resolution order</strong> · geo: workspace override → platform default → centroid fallback; tiles: Map &amp; Geo tile URL → workspace override → tiles not configured.
          Operators can re-enrich recent visitor sessions from the Visitors page header (admin role only).
        </div>
      </CardContent>
    </Card>
  );
}