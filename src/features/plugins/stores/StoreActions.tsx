/**
 * What can be asked of a connected store: whether it answers, a fresh copy of
 * its products, our plugin once more, and an end to the connection. What a
 * check found stays on the page, under the buttons.
 */
import { useEffect, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Loader2, PackageSearch, RefreshCw, Unplug } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useTranslation, type TranslationKey } from '@/i18n';
import { formatTime } from '@/lib/date';
import { toast } from '@/lib/toast';
import { GuideList } from '../GuideText';
import { useGuideParams } from '../guides/params';
import { usePluginErrors } from '../pluginErrors';
import { usePluginNames } from '../pluginNames';
import { ConfirmDialog } from '../ui';
import { storesApi, type StoreCheck, type StoreConnection, type StoreProvider } from './api';
import { DownloadLink } from './PackageDownload';
import { copiesProducts, isCopying, storeName, storeProblem } from './storeState';

/** A check calls the shop's own server: the button rests this long after one. */
const CHECK_REST_MS = 10_000;

interface StoreActionProps {
  workspaceId: string;
  provider: StoreProvider;
  store: StoreConnection;
  refresh: () => Promise<void>;
}

export function StoreActions({ readOnly, packagePath, ...props }: StoreActionProps & {
  readOnly: boolean;
  /** Our plugin, to install it again; null where the page offers it already. */
  packagePath: string | null;
}) {
  const { t } = useTranslation();
  // Switched off or stopped by the plan, nothing is read from the store: it can only be let go.
  const asks = !readOnly && !props.store.paused;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {asks && <CheckConnection {...props} />}
      {asks && copiesProducts(props.provider) && <SyncNow {...props} />}
      {packagePath && <DownloadLink path={packagePath} variant="ghost">{t('plugins.stores.download.again')}</DownloadLink>}
      <Disconnect {...props} />
    </div>
  );
}

function CheckConnection({ workspaceId, provider, store, refresh }: StoreActionProps) {
  const { t } = useTranslation();
  const { nameOf } = usePluginNames();
  const { words, toastError } = usePluginErrors(nameOf(provider));
  const [state, setState] = useState<'ready' | 'checking' | 'resting'>('ready');
  const [found, setFound] = useState<StoreCheck | null>(null);

  const check = async () => {
    setState('checking');
    try {
      setFound(await storesApi.check(workspaceId, store.id));
    } catch (error) {
      setFound(null);
      toastError(error);
    }
    await refresh();
    setState('resting');
  };

  useEffect(() => {
    if (state !== 'resting') return;
    const timer = window.setTimeout(() => setState('ready'), CHECK_REST_MS);
    return () => window.clearTimeout(timer);
  }, [state]);

  const result = () => {
    if (!found || state === 'checking') return null;
    const time = formatTime(found.at);
    if (found.ok) return t('plugins.stores.check.ok', { time });
    // The reason can be lost on its way here; the store's row, read again since, has it too.
    const code = found.code ?? storeProblem(store);
    return code ? t('plugins.stores.check.problem', { time, problem: words(code).title }) : t('plugins.stores.check.unclear', { time });
  };

  return (
    <>
      <Button type="button" variant="outline" disabled={state !== 'ready'} onClick={() => void check()}>
        {state === 'checking' ? <Loader2 className="animate-spin" aria-hidden /> : <RefreshCw aria-hidden />}
        {t(state === 'checking' ? 'plugins.stores.actions.checking' : 'plugins.stores.actions.check')}
      </Button>
      <p role="status" className="order-last basis-full text-sm text-muted-foreground">{result()}</p>
    </>
  );
}

function SyncNow({ workspaceId, provider, store, refresh }: StoreActionProps) {
  const { t } = useTranslation();
  const { nameOf } = usePluginNames();
  const { toastError } = usePluginErrors(nameOf(provider));
  const sync = useMutation({
    mutationFn: () => storesApi.sync(workspaceId, store.id),
    onError: toastError,
    onSettled: refresh,
  });
  const busy = sync.isPending || isCopying(store);
  return (
    <Button type="button" variant="outline" disabled={busy} onClick={() => sync.mutate()}>
      {busy ? <Loader2 className="animate-spin" aria-hidden /> : <PackageSearch aria-hidden />}
      {t(busy ? 'plugins.stores.actions.syncing' : 'plugins.stores.actions.sync')}
    </Button>
  );
}

function Disconnect({ workspaceId, provider, store, refresh }: StoreActionProps) {
  const { t } = useTranslation();
  const { nameOf } = usePluginNames();
  const { toastError } = usePluginErrors(nameOf(provider));
  const params = useGuideParams(provider);
  const [asking, setAsking] = useState(false);
  const name = storeName(store);
  const disconnect = useMutation({
    mutationFn: () => storesApi.disconnect(workspaceId, store.id),
    onSuccess: () => toast.success(t('plugins.stores.disconnect.done', { name })),
    onError: toastError,
    onSettled: async () => {
      setAsking(false);
      await refresh();
    },
  });

  return (
    <>
      <Button
        type="button"
        variant="outline"
        disabled={disconnect.isPending}
        className="ms-auto border-destructive/40 text-destructive hover:bg-destructive/10 hover:text-destructive"
        onClick={() => setAsking(true)}
      >
        <Unplug aria-hidden />
        {t('plugins.stores.disconnect.action')}
      </Button>
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title={t('plugins.stores.disconnect.title', { name })}
        description={t('plugins.stores.disconnect.body')}
        confirmLabel={t('plugins.stores.disconnect.action')}
        cancelLabel={t('plugins.stores.disconnect.cancel')}
        destructive
        busy={disconnect.isPending}
        onConfirm={() => disconnect.mutate()}
      >
        <GuideList
          items={[
            ...(copiesProducts(provider) ? [t('plugins.stores.disconnect.copies')] : []),
            t('plugins.stores.disconnect.stays'),
            // Our side does not tell the shop: what is left to do there.
            t(`plugins.${provider}.disconnectThere` as TranslationKey, { ...params }),
          ]}
        />
      </ConfirmDialog>
    </>
  );
}
