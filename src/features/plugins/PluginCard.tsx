/**
 * One plugin in the list: what it is, what it is in this workspace, and the
 * one thing to do next. The whole card opens the plugin's page; the switch
 * and the button sit above that.
 */
import type { ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { PluginLogo } from '@/components/plugins/PluginLogo';
import { TLatin } from '@/features/aiModels/shared';
import { StatusChip } from '@/features/calls/callCenterUi';
import { useTranslation } from '@/i18n';
import type { PluginCatalogItem } from '@/lib/plugins-api';
import { cn } from '@/lib/utils';
import type { PluginState } from '../../../shared/plugins/state';
import { cannotSwitchOn, pluginKindOf } from './panel';
import { usePluginNames } from './pluginNames';
import { PluginSwitch } from './PluginSwitch';
import { StateChip } from './ui';
import { usePlansWith } from './usePlansWith';
import { usePluginActions } from './usePlugins';

/** Nobody in the workspace can do anything about these: the card steps back. */
const OUT_OF_REACH: ReadonlySet<PluginState> = new Set<PluginState>(['coming_soon', 'unavailable', 'maintenance']);
const SWITCHABLE: ReadonlySet<PluginState> = new Set<PluginState>(['active', 'attention', 'paused']);

export function PluginCard({ plugin, workspaceId, slug }: { plugin: PluginCatalogItem; workspaceId: string; slug: string }) {
  const { t } = useTranslation();
  const { nameOf, descriptionOf } = usePluginNames();
  const { state, accounts } = plugin;
  const name = nameOf(plugin.id);
  const description = descriptionOf(plugin.id);
  const page = `/${slug}/plugins/${plugin.id}`;
  const outOfReach = OUT_OF_REACH.has(state);

  return (
    <Card
      data-plugin-card={plugin.id}
      data-plugin-blocked={outOfReach ? '' : undefined}
      className={cn(
        'group relative flex flex-col gap-3.5 overflow-hidden rounded-2xl border-border/60 p-5 shadow-sm transition-all',
        outOfReach
          ? 'opacity-75'
          : 'hover:-translate-y-0.5 hover:border-primary/30 hover:shadow-md motion-reduce:transform-none',
      )}
    >
      <div className="flex items-start gap-3.5">
        <PluginLogo id={plugin.id} />
        <div className="min-w-0 flex-1 space-y-1.5">
          <h3 className="font-semibold leading-snug text-foreground">
            {state === 'coming_soon' ? (
              name
            ) : (
              <Link
                to={page}
                className="after:absolute after:inset-0 after:rounded-2xl focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring"
              >
                {name}
              </Link>
            )}
          </h3>
          <div className="flex flex-wrap items-center gap-1.5">
            <StateChip state={state} />
            {plugin.rolloutStatus === 'beta' && <StatusChip>{t('plugins.card.beta')}</StatusChip>}
          </div>
        </div>
        {/* A plugin with several stores is switched store by store, on its page. */}
        {SWITCHABLE.has(state) && accounts.length === 1 && (
          <PluginSwitch
            workspaceId={workspaceId}
            pluginId={plugin.id}
            accounts={accounts}
            isStore={pluginKindOf(plugin) === 'store'}
            disabled={cannotSwitchOn(plugin)}
            showLabel={false}
            className="relative z-10 shrink-0"
          />
        )}
      </div>

      {description && <p className="text-sm leading-relaxed text-muted-foreground">{description}</p>}

      {state !== 'coming_soon' && (
        <div className="mt-auto flex items-center justify-between gap-3 border-t border-border/50 pt-3">
          <span className="min-w-0 text-xs leading-relaxed text-muted-foreground">
            <CardLine plugin={plugin} />
          </span>
          <CardAction plugin={plugin} name={name} workspaceId={workspaceId} slug={slug} page={page} />
        </div>
      )}
    </Card>
  );
}

/** The account it is connected to, or the plans that have it. */
function CardLine({ plugin: { state, accounts, planKeys } }: { plugin: PluginCatalogItem }): ReactNode {
  const { t } = useTranslation();
  const plansWith = usePlansWith();
  if (accounts.length > 1) return t('plugins.card.connectedStores', { count: accounts.length });
  const account = accounts[0]?.label ?? accounts[0]?.name;
  if (account) {
    return (
      <span className="block break-words">
        <TLatin text={({ account: value }) => t('plugins.card.connectedTo', { account: value })} values={{ account }} />
      </span>
    );
  }
  if (state !== 'locked') return null;
  const plans = plansWith(planKeys);
  if (plans === undefined) return null;
  return plans ? t('plugins.card.inPlans', { plans }) : t('plugins.card.askSupport');
}

function CardAction({ plugin, name, workspaceId, slug, page }: {
  plugin: PluginCatalogItem;
  name: string;
  workspaceId: string;
  slug: string;
  page: string;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const plansWith = usePlansWith();
  const { install } = usePluginActions(workspaceId, plugin.id);

  // A store's plugin is installed on the shop's own site: nothing is
  // installed here, so its button opens the steps.
  if (plugin.state === 'available' && pluginKindOf(plugin) !== 'store') {
    return (
      <Button
        size="sm"
        className="relative z-10 shrink-0"
        disabled={install.isPending}
        aria-label={`${t('plugins.card.install')}: ${name}`}
        onClick={() => install.mutate(undefined, { onSuccess: () => navigate(page) })}
      >
        {install.isPending && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}
        {t('plugins.card.install')}
      </Button>
    );
  }

  // The plans help only when one of them has it; its page says what does otherwise.
  const billing = plansWith(plugin.planKeys) === null ? null : `/${slug}/billing`;
  const { label, to, primary } = linkOf(plugin.state, page, billing);
  return (
    <Button asChild size="sm" variant={primary ? 'default' : 'outline'} className="relative z-10 shrink-0">
      <Link to={to} aria-label={`${t(label)}: ${name}`}>{t(label)}</Link>
    </Button>
  );
}

function linkOf(state: PluginState, page: string, billing: string | null) {
  const details = { label: 'plugins.card.details', to: page, primary: false } as const;
  switch (state) {
    case 'available':
      return { label: 'plugins.card.setUp', to: page, primary: true } as const;
    case 'setup':
      return { label: 'plugins.card.continueSetUp', to: page, primary: true } as const;
    case 'attention':
      return { label: 'plugins.card.fix', to: page, primary: true } as const;
    case 'active':
    case 'paused':
      return { label: 'plugins.card.manage', to: page, primary: false } as const;
    case 'locked':
    case 'stopped':
      return billing ? { label: 'plugins.card.plans', to: billing, primary: false } as const : details;
    default:
      return details;
  }
}
