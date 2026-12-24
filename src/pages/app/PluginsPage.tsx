/**
 * The Plugins list: every service the workspace can connect, grouped by what
 * it is for. What a plugin is in this workspace, and whether it can be set up,
 * is the server's answer (shared/plugins/state.ts); this page only shows it.
 */

import { useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Puzzle, Search, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { StatusChip } from '@/features/calls/callCenterUi';
import { byDisplayOrder, PLUGIN_GROUPS, pluginGroupOf, type PluginGroup } from '@/features/plugins/display';
import { useListPlace } from '@/features/plugins/pagePlace';
import { PluginCard } from '@/features/plugins/PluginCard';
import { usePluginNames } from '@/features/plugins/pluginNames';
import { Notice } from '@/features/plugins/ui';
import { usePluginCatalog } from '@/features/plugins/usePlugins';
import { useEdition } from '@/hooks/useEdition';
import { useActiveWorkspace } from '@/hooks/useWorkspace';
import { useTranslation } from '@/i18n';
import { foldForSearch } from '@/lib/foldForSearch';
import type { PluginCatalogItem } from '@/lib/plugins-api';
import { cn } from '@/lib/utils';
import { ErrorState } from './billing/shared';
import { isChannelAllowedInEdition } from '../../../shared/edition';

export default function PluginsPage() {
  const { t, dir } = useTranslation();
  const { edition } = useEdition();
  const { slug = '' } = useParams();
  const { workspace } = useActiveWorkspace();
  const workspaceId = workspace?.id ?? '';
  const { data, isError, refetch } = usePluginCatalog(workspaceId);
  const { nameOf, descriptionOf } = usePluginNames();
  const [search, setSearch] = useState('');
  const [chosen, setGroup] = useState<PluginGroup | 'all'>('all');
  const page = useRef<HTMLDivElement>(null);
  useListPlace(page, !!data);

  const plugins = useMemo(
    // Defense in depth: the server lists no Bale outside the Iranian edition.
    () => (data ?? []).filter((plugin) => isChannelAllowedInEdition(plugin.id, edition)).sort(byDisplayOrder),
    [data, edition],
  );

  // Another workspace, or a plugin taken off the list, may leave nothing of the group that was chosen.
  const groups = PLUGIN_GROUPS.filter((key) => key !== 'comingSoon' && plugins.some((plugin) => pluginGroupOf(plugin) === key));
  const group = (groups.length > 1 && groups.find((key) => key === chosen)) || 'all';
  const query = foldForSearch(search);
  const shown = useMemo(
    () =>
      plugins.filter((plugin) => {
        if (group !== 'all' && pluginGroupOf(plugin) !== group) return false;
        return !query || [plugin.id, nameOf(plugin.id), descriptionOf(plugin.id)].some((text) => foldForSearch(text).includes(query));
      }),
    [plugins, group, query, nameOf, descriptionOf],
  );

  const showAll = () => {
    setSearch('');
    setGroup('all');
  };

  return (
    <div ref={page} className="space-y-6 animate-fade-in" dir={dir}>
      <div data-page-hero="plugins" className="relative overflow-hidden rounded-2xl border border-border/60 bg-gradient-to-br from-primary/10 via-primary/5 to-transparent p-6 sm:p-8">
        <div className="pointer-events-none absolute -top-16 -end-16 h-56 w-56 rounded-full bg-primary/20 blur-3xl" />
        <div className="pointer-events-none absolute -bottom-20 -start-10 h-48 w-48 rounded-full bg-primary/10 blur-3xl" />
        <div className="relative flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex items-start gap-4">
            <div data-hero-icon className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-primary to-primary/60 shadow-lg shadow-primary/30">
              <Puzzle className="h-6 w-6 text-primary-foreground" aria-hidden />
            </div>
            <div>
              <h1 tabIndex={-1} className="text-2xl font-bold tracking-tight outline-none sm:text-3xl">{t('plugins.title')}</h1>
              <p className="mt-1.5 max-w-xl text-sm text-muted-foreground">{t('plugins.subtitle')}</p>
            </div>
          </div>
          <Counts plugins={plugins} />
        </div>
      </div>

      <AttentionBanner plugins={plugins} slug={slug} />

      {!data && isError ? (
        <ErrorState message={t('plugins.list.loadFailed')} retryLabel={t('plugins.list.retry')} onRetry={() => void refetch()} />
      ) : !data ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3" aria-busy>
          {Array.from({ length: 6 }, (_, index) => <Skeleton key={index} className="h-48 rounded-2xl" />)}
        </div>
      ) : plugins.length === 0 ? (
        <Card data-empty-card="plugins" className="p-12 text-center text-sm text-muted-foreground">{t('plugins.list.empty')}</Card>
      ) : (
        <>
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <GroupTabs groups={groups} group={group} onChange={setGroup} />
            <SearchField value={search} onChange={setSearch} />
          </div>

          {shown.length === 0 ? (
            <Card data-empty-card="plugins-search" className="space-y-4 p-12 text-center text-sm text-muted-foreground">
              <p>{t('plugins.list.noResults', { query: search.trim() })}</p>
              <Button variant="outline" size="sm" onClick={showAll}>{t('plugins.list.showAll')}</Button>
            </Card>
          ) : (
            PLUGIN_GROUPS.map((key) => {
              const list = shown.filter((plugin) => pluginGroupOf(plugin) === key);
              if (!list.length) return null;
              return (
                <section key={key} aria-labelledby={`plugins-${key}`} className="space-y-3">
                  <div>
                    <h2 id={`plugins-${key}`} className="text-base font-semibold text-foreground">{t(`plugins.group.${key}.title`)}</h2>
                    <p className="mt-0.5 text-sm text-muted-foreground">{t(`plugins.group.${key}.hint`)}</p>
                  </div>
                  <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                    {list.map((plugin) => <PluginCard key={plugin.id} plugin={plugin} workspaceId={workspaceId} slug={slug} />)}
                  </div>
                </section>
              );
            })
          )}
        </>
      )}
    </div>
  );
}

const COUNTED = [
  { state: 'active', tone: 'success' },
  { state: 'attention', tone: 'warning' },
  { state: 'available', tone: 'info' },
] as const;

/** How many work, how many need someone, how many could be added: each only when there are any. */
function Counts({ plugins }: { plugins: readonly PluginCatalogItem[] }) {
  const { t } = useTranslation();
  const counts = COUNTED
    .map(({ state, tone }) => ({ state, tone, count: plugins.filter((plugin) => plugin.state === state).length }))
    .filter(({ count }) => count > 0);
  if (!counts.length) return null;
  return (
    <ul aria-label={t('plugins.count.label')} className="flex flex-wrap items-center gap-2 lg:shrink-0 lg:flex-nowrap">
      {counts.map(({ state, tone, count }) => (
        <li key={state}>
          <StatusChip tone={tone} dot className="bg-card px-3 py-1 text-xs">
            <span className="text-foreground">{t(`plugins.count.${state}`, { count })}</span>
          </StatusChip>
        </li>
      ))}
    </ul>
  );
}

function AttentionBanner({ plugins, slug }: { plugins: readonly PluginCatalogItem[]; slug: string }) {
  const { t } = useTranslation();
  const { nameOf } = usePluginNames();
  const waiting = plugins.filter((plugin) => plugin.state === 'attention');
  if (!waiting.length) return null;
  return (
    <Notice
      tone="warning"
      title={waiting.length === 1 ? t('plugins.attentionBanner.titleOne', { name: nameOf(waiting[0].id) }) : t('plugins.attentionBanner.title')}
      action={waiting.map((plugin) => (
        <Button key={plugin.id} asChild size="sm" variant="outline">
          <Link to={`/${slug}/plugins/${plugin.id}`}>{t('plugins.attentionBanner.open', { name: nameOf(plugin.id) })}</Link>
        </Button>
      ))}
    />
  );
}

function GroupTabs({ groups, group, onChange }: {
  groups: readonly PluginGroup[];
  group: PluginGroup | 'all';
  onChange: (group: PluginGroup | 'all') => void;
}) {
  const { t } = useTranslation();
  if (groups.length < 2) return <span />;
  return (
    <nav
      data-filter-tabs
      data-art-strip
      aria-label={t('plugins.title')}
      className="scrollbar-hide flex min-w-0 items-center gap-1 overflow-x-auto border-b border-border/60"
    >
      {(['all', ...groups] as const).map((key) => {
        const active = group === key;
        return (
          <button
            key={key}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(key)}
            className={cn(
              'relative shrink-0 whitespace-nowrap px-3.5 py-2.5 text-sm font-medium transition-colors',
              'rounded-t-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
              active ? 'text-foreground' : 'text-muted-foreground hover:text-foreground',
            )}
          >
            {key === 'all' ? t('plugins.filterAll') : t(`plugins.group.${key}.title`)}
            {active && <span aria-hidden className="absolute inset-x-2 bottom-0 h-0.5 rounded-full bg-primary" />}
          </button>
        );
      })}
    </nav>
  );
}

function SearchField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const { t } = useTranslation();
  return (
    <div className="relative w-full shrink-0 sm:w-64">
      <Search className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
      <Input
        type="text"
        role="searchbox"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={t('plugins.search')}
        aria-label={t('plugins.search')}
        className="pe-10 ps-9"
      />
      {value && (
        <button
          type="button"
          onClick={() => onChange('')}
          aria-label={t('plugins.searchClear')}
          className="absolute end-0 top-0 flex h-full w-10 items-center justify-center rounded-md text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <X className="h-4 w-4" aria-hidden />
        </button>
      )}
    </div>
  );
}
