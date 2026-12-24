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
import { PluginApiError } from '@/lib/plugins-api';
import { toast } from '@/lib/toast';
import { GuideList } from '../GuideText';
import { useGuideParams } from '../guides/params';
import { usePluginErrors } from '../pluginErrors';
import { usePluginNames } from '../pluginNames';
import { ConfirmDialog, EndingButton } from '../ui';
import { storesApi, type StoreCheck, type StoreConnection, type StoreProvider } from './api';
import { DownloadLink } from './PackageDownload';
import { copiesProducts, isCopying, storeName, storeProblem } from './storeState';

/** A check calls the shop's own server: the button rests this long after one. OpenCart's is refused for a minute. */
const restAfterCheck = (provider: StoreProvider) => (provider === 'opencart' ? 60_000 : 10_000);

interface StoreActionProps {
  workspaceId: string;
  provider: StoreProvider;
  store: StoreConnection;
  refresh: () => Promise<void>;
}

export function StoreActions({ off, packagePath, ...props }: StoreActionProps & {
  /** Nothing is read from it: it can only be let go. */
  off: boolean;
  /** Our plugin, to install it again; null where the page offers it already. */
  packagePath: string | null;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-wrap items-center gap-2">
      {!off && <CheckConnection {...props} />}
      {!off && copiesProducts(props.provider) && <SyncNow {...props} />}
      {packagePath && <DownloadLink path={packagePath} variant="ghost">{t('plugins.stores.download.again')}</DownloadLink>}
      <Disconnect {...props} off={off} />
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
    let sent = true;
    try {
      setFound(await storesApi.check(workspaceId, store.id));
    } catch (error) {
      // Not asked: what the last check found, and when, stays as true as it was.
      toastError(error);
      sent = !(error instanceof PluginApiError && error.code === 'network');
    }
    await refresh();
    setState(sent ? 'resting' : 'ready');
  };

  useEffect(() => {
    if (state !== 'resting') return;
    const timer = window.setTimeout(() => setState('ready'), restAfterCheck(provider));
    return () => window.clearTimeout(timer);
  }, [state, provider]);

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
    // Without a connection it fails at once and says so. Held back until there is one, it would be carried out long after.
    networkMode: 'always',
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

function Disconnect({ workspaceId, provider, store, off, refresh }: StoreActionProps & { off: boolean }) {
  const { t } = useTranslation();
  const { nameOf } = usePluginNames();
  const { toastError } = usePluginErrors(nameOf(provider));
  const params = useGuideParams(provider);
  const [asking, setAsking] = useState(false);
  const name = storeName(store);
  const disconnect = useMutation({
    networkMode: 'always',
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
      <EndingButton className="ms-auto" onClick={() => setAsking(true)}>
        <Unplug aria-hidden />
        {t('plugins.stores.disconnect.action')}
      </EndingButton>
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title={t('plugins.stores.disconnect.title', { name })}
        // The smaller step is offered while there is one.
        description={[t('plugins.stores.disconnect.body'), !off && t('plugins.stores.disconnect.switchOffInstead')].filter(Boolean).join(' ')}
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
