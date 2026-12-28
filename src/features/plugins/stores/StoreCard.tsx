/**
 * One connected store: which it is and how it is doing, what can be asked of
 * it, and what the assistant may read in it.
 */
import { ExternalLink, Store } from 'lucide-react';
import { runsPreviousBuild } from '@/components/plugins/pluginDownloads';
import { Panel, SectionHeading, StatusChip } from '@/features/calls/callCenterUi';
import { useTranslation } from '@/i18n';
import { formatDateTime } from '@/lib/date';
import { usePlanAccess } from '@/hooks/useEntitlements';
import { CART_SINCE, cartState, hasCards } from '@/features/widgetShop/cartStores';
import { shopWords } from '@/features/widgetShop/words';
import type { PluginBlockReason } from '../../../../shared/plugins/state';
import { PluginSwitch } from '../PluginSwitch';
import { FactList, type Fact } from '../ui';
import type { StoreConnection, StoreFeatures, StoreProvider } from './api';
import { StoreActions } from './StoreActions';
import { StoreNotices } from './StoreNotices';
import { StorePermissions } from './StorePermissions';
import { WIDGET_CART_KEY } from '../../../../shared/visitorWidgetPlanKeys';
import { copiesProducts, healthLook, isCopyDue, lastCheckOf, needsUpdate, storeName } from './storeState';

export function StoreCard({ workspaceId, provider, store, oneOfSeveral, features, stopped, blockedReason, packagePath, refresh }: {
  workspaceId: string;
  provider: StoreProvider;
  store: StoreConnection;
  /** Beside other stores of the same plugin: it gets a switch of its own. */
  oneOfSeveral: boolean;
  features: StoreFeatures;
  /** The plan stops it: nothing is read from it, and it can only be let go. */
  stopped: boolean;
  /** Why it cannot be switched on again now. */
  blockedReason?: PluginBlockReason | null;
  /** The package of our plugin that fits this store. */
  packagePath: string;
  refresh: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const name = storeName(store);
  const { health, tone } = healthLook(store);
  const paused = !!store.paused;
  const off = stopped || paused;
  const updating = runsPreviousBuild(store.plugin_edition) || needsUpdate(store);
  const state = stopped ? 'plugins.state.stopped' : paused ? 'plugins.state.paused' : (`plugins.stores.health.${health}` as const);

  return (
    <Panel role="group" aria-label={name} tabIndex={-1} data-store={store.id} className="space-y-5 outline-none sm:p-5">
      {/* Where the two do not fit on one line the state goes under the name, which tells the stores apart. */}
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <SectionHeading icon={Store} wrap className="min-w-0 max-w-full" title={store.store_name || <span dir="ltr" data-latin-digits>{name}</span>} />
        <StatusChip tone={off ? 'neutral' : tone} dot>
          <span className="text-foreground">{t(state)}</span>
        </StatusChip>
      </div>
      {oneOfSeveral && (
        <div className="flex items-center justify-between gap-4 rounded-lg border border-border/70 bg-muted/30 px-3 py-2.5">
          <span className="text-sm text-foreground">{t('plugins.stores.useStore')}</span>
          <PluginSwitch
            workspaceId={workspaceId}
            pluginId={provider}
            accounts={[{ connectionId: store.id, label: name, name: null, connectedAt: null, lastActivityAt: null, paused, problem: null }]}
            store={{ connectionId: store.id, label: name }}
            blockedReason={blockedReason}
            disabled={stopped}
          />
        </div>
      )}
      <StoreNotices provider={provider} store={store} off={off} packagePath={packagePath} />
      <StoreFacts workspaceId={workspaceId} provider={provider} store={store} off={off} />
      <StoreActions
        workspaceId={workspaceId}
        provider={provider}
        store={store}
        off={off}
        // Offered beside the news of an update, and under the stores of OpenCart.
        packagePath={updating || provider === 'opencart' ? null : packagePath}
        refresh={refresh}
      />
      <StorePermissions workspaceId={workspaceId} provider={provider} store={store} features={features} disabled={stopped} refresh={refresh} />
    </Panel>
  );
}

function StoreFacts({ workspaceId, provider, store, off }: { workspaceId: string; provider: StoreProvider; store: StoreConnection; off: boolean }) {
  const { t, locale } = useTranslation();
  const version = (label: string, value: string | null | undefined): Fact | false => !!value && { label, value, code: true };
  const checkedAt = lastCheckOf(store);
  // What the visitors' cart still needs of the store (Widget → Shopping), where the plan has it.
  const cartPlanned = usePlanAccess(workspaceId).feature(WIDGET_CART_KEY);
  const w = shopWords(t, locale);

  const lastCopy = () => {
    const { sync } = store;
    if (!sync) return t('plugins.stores.facts.notYet');
    const time = formatDateTime(sync.at);
    if (sync.status === 'completed') return time;
    if (sync.status === 'failed') return t('plugins.stores.copy.failed', { time });
    return t(sync.status === 'running' ? 'plugins.stores.copy.running' : sync.error ? 'plugins.stores.copy.retrying' : 'plugins.stores.copy.queued');
  };

  return (
    <FactList
      facts={[
        {
          label: t('plugins.stores.facts.address'),
          value: (
            <a href={store.store_id} target="_blank" rel="noopener noreferrer" className="break-all text-primary underline-offset-4 hover:underline">
              {store.store_id}
              <ExternalLink className="ms-1 inline h-3 w-3 align-baseline" aria-hidden />
            </a>
          ),
          code: true,
        },
        { label: t('plugins.stores.facts.lastCheck'), value: checkedAt ? formatDateTime(checkedAt) : t('plugins.stores.facts.notYet') },
        version(t('plugins.stores.facts.wordpress'), store.wordpress_version),
        version(t('plugins.stores.facts.woocommerce'), store.woocommerce_version),
        provider !== 'woocommerce' && version(t(`plugins.stores.facts.${provider}`), store.platform_version),
        version(t('plugins.stores.facts.plugin'), store.connector_version),
        // While they are first copied it knows none of them, whatever their number so far.
        typeof store.product_count === 'number' && store.catalog_ready !== false && {
          label: t('plugins.stores.facts.products'),
          value: new Intl.NumberFormat(locale).format(store.product_count),
        },
        // Nothing is copied from a store that is off, whatever was on its way.
        copiesProducts(provider) && store.sync !== undefined && !(off && isCopyDue(store)) && {
          label: t('plugins.stores.facts.lastCopy'),
          value: lastCopy(),
        },
        !off && cartPlanned && hasCards(provider) && {
          label: w('stores.fact.label'),
          value: w(`stores.fact.${cartState(store)}`, { version: CART_SINCE[provider] }),
        },
      ]}
    />
  );
}
