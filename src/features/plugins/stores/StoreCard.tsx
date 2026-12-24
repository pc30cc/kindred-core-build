/**
 * One connected store: which it is and how it is doing, what can be asked of
 * it, and what the assistant may read in it.
 */
import { ExternalLink, Store } from 'lucide-react';
import { runsPreviousBuild } from '@/components/plugins/pluginDownloads';
import { Panel, SectionHeading, StatusChip } from '@/features/calls/callCenterUi';
import { useTranslation } from '@/i18n';
import { formatDateTime } from '@/lib/date';
import { PluginSwitch } from '../PluginSwitch';
import { FactList, type Fact } from '../ui';
import type { StoreConnection, StoreFeatures, StoreProvider } from './api';
import { StoreActions } from './StoreActions';
import { StoreNotices } from './StoreNotices';
import { StorePermissions } from './StorePermissions';
import { copiesProducts, healthLook, lastCheckOf, needsUpdate, storeName } from './storeState';

export function StoreCard({ workspaceId, provider, store, oneOfSeveral, features, readOnly, packagePath, refresh }: {
  workspaceId: string;
  provider: StoreProvider;
  store: StoreConnection;
  /** Beside other stores of the same plugin: it gets a switch of its own. */
  oneOfSeveral: boolean;
  features: StoreFeatures;
  readOnly: boolean;
  /** The package of our plugin that fits this store. */
  packagePath: string;
  refresh: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const name = storeName(store);
  const { health, tone } = healthLook(store);
  const paused = !!store.paused;
  const updating = runsPreviousBuild(store.plugin_edition) || needsUpdate(store);

  return (
    <Panel className="space-y-5 sm:p-5" data-store={store.id}>
      <SectionHeading
        icon={Store}
        title={store.store_name || <span dir="ltr" data-latin-digits>{name}</span>}
        action={
          <StatusChip tone={paused ? 'neutral' : tone} dot>
            <span className="text-foreground">{t(paused ? 'plugins.state.paused' : `plugins.stores.health.${health}`)}</span>
          </StatusChip>
        }
      />
      {oneOfSeveral && (
        <div className="flex items-center justify-between gap-4 rounded-lg border border-border/70 bg-muted/30 px-3 py-2.5">
          <span className="text-sm text-foreground">{t('plugins.stores.useStore')}</span>
          <PluginSwitch
            workspaceId={workspaceId}
            pluginId={provider}
            accounts={[{ connectionId: store.id, label: name, name: null, connectedAt: null, lastActivityAt: null, paused, problem: null }]}
            store={{ connectionId: store.id, label: name }}
            disabled={readOnly}
          />
        </div>
      )}
      <StoreNotices provider={provider} store={store} packagePath={packagePath} />
      <StoreFacts provider={provider} store={store} />
      <StoreActions
        workspaceId={workspaceId}
        provider={provider}
        store={store}
        readOnly={readOnly}
        // Offered beside the news of an update, and under the stores of OpenCart.
        packagePath={updating || provider === 'opencart' ? null : packagePath}
        refresh={refresh}
      />
      <StorePermissions workspaceId={workspaceId} provider={provider} store={store} features={features} readOnly={readOnly} refresh={refresh} />
    </Panel>
  );
}

function StoreFacts({ provider, store }: { provider: StoreProvider; store: StoreConnection }) {
  const { t, locale } = useTranslation();
  const version = (label: string, value: string | null | undefined): Fact | false => !!value && { label, value, code: true };
  const checkedAt = lastCheckOf(store);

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
        typeof store.product_count === 'number' && {
          label: t('plugins.stores.facts.products'),
          value: new Intl.NumberFormat(locale).format(store.product_count),
        },
        copiesProducts(provider) && store.sync !== undefined && { label: t('plugins.stores.facts.lastCopy'), value: lastCopy() },
      ]}
    />
  );
}
