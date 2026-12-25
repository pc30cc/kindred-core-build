// ============================================
// VISITOR INTELLIGENCE SECTION
//
// Visibility & guidance layer for Geo Enrichment + Map Tiles providers.
// Both are set in Super Admin → Map & Geo. The section says so, and shows the
// recommended self-host vs simple combinations. A vendor saved in Providers is
// read by neither, so none is called active here.
// ============================================

import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { MapPin, Map as MapIcon, AlertTriangle, CheckCircle2 } from 'lucide-react';
import { useI18n } from '@/i18n';

function StatusRow({ icon: Icon, title, source, note }: {
  icon: typeof MapPin;
  title: string;
  source: string;
  note: string;
}) {
  return (
    <div className="flex items-start gap-3 p-3 rounded-md border border-border bg-muted/20">
      <div className="p-1.5 rounded-md bg-muted">
        <Icon className="h-4 w-4 text-muted-foreground" />
      </div>
      <div className="flex-1 min-w-0">
        <span className="text-xs font-semibold text-foreground">{title}</span>
        <div className="mt-1 text-[12px] font-medium text-foreground truncate">{source}</div>
        <div className="mt-1.5 flex items-start gap-1 text-[11px] text-amber-700 dark:text-amber-400">
          <AlertTriangle className="h-3 w-3 mt-0.5 shrink-0" />
          {note}
        </div>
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
  return (
    <Card className="bg-card border-border">
      <CardHeader className="pb-3">
        <CardTitle className="text-sm text-foreground flex items-center gap-2">
          <MapPin className="h-4 w-4 text-admin-accent" />
          Visitor Intelligence — Geo &amp; Map
        </CardTitle>
        <p className="text-[11px] text-muted-foreground mt-1">
          {t('adminProviders.visitorIntel.intro')}
        </p>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid gap-2 md:grid-cols-2">
          <StatusRow
            icon={MapPin}
            title={t('adminProviders.types.geo_enrichment.label')}
            source={t('adminProviders.mapTilesSource.label')}
            note={t('adminProviders.geoSource.note')}
          />
          <StatusRow
            icon={MapIcon}
            title={t('adminProviders.types.map_tiles.label')}
            source={t('adminProviders.mapTilesSource.label')}
            note={t('adminProviders.mapTilesSource.note')}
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
              geo="MaxMind Local DB"
              map="MapTiler / Mapbox"
            />
          </div>
        </div>

        <div className="text-[11px] text-muted-foreground border-t border-border pt-2 leading-relaxed">
          {t('adminProviders.visitorIntel.reenrich')}
        </div>
      </CardContent>
    </Card>
  );
}