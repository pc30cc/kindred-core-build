/**
 * What the owner should know about a connected store before anything else:
 * what to put right, a new version of our plugin, and products that are not
 * copied yet. Nothing while all is well.
 */
import { PreviousPluginNotice } from '@/components/plugins/PreviousPluginNotice';
import { runsPreviousBuild } from '@/components/plugins/pluginDownloads';
import { TLatin } from '@/features/aiModels/shared';
import { useTranslation } from '@/i18n';
import { pluginErrorKeyOf } from '../../../../shared/plugins/errorCodes';
import { GuideList } from '../GuideText';
import { usePluginGuide } from '../guides';
import { useGuideParams } from '../guides/params';
import { usePluginErrors } from '../pluginErrors';
import { usePluginNames } from '../pluginNames';
import { Notice } from '../ui';
import type { StoreConnection, StoreProvider } from './api';
import { DownloadLink } from './PackageDownload';
import { awaitsFirstCopy, copyFailed, needsUpdate, storeProblem } from './storeState';

interface StoreNoticeProps {
  provider: StoreProvider;
  store: StoreConnection;
  /** The package this store is updated with. */
  packagePath: string;
}

export function StoreNotices({ provider, store, off, packagePath }: StoreNoticeProps & {
  /** Nothing is read from it: what went wrong before is no news, and no copy is on its way. */
  off: boolean;
}) {
  const { t } = useTranslation();
  return (
    <>
      {!off && <ProblemNotice provider={provider} store={store} />}
      {runsPreviousBuild(store.plugin_edition)
        ? <PreviousPluginNotice pluginEdition={store.plugin_edition} downloadPath={packagePath} />
        : needsUpdate(store) && <UpdateNotice provider={provider} store={store} packagePath={packagePath} />}
      {!off && awaitsFirstCopy(store) && (
        <Notice tone="info" busy title={t('plugins.stores.copy.firstTitle')}>
          <p>{t('plugins.stores.copy.firstBody')}</p>
        </Notice>
      )}
    </>
  );
}

/** The store cannot be read, or its products could not be copied. */
function ProblemNotice({ provider, store }: Omit<StoreNoticeProps, 'packagePath'>) {
  const { t } = useTranslation();
  const { nameOf } = usePluginNames();
  const { words } = usePluginErrors(nameOf(provider));
  const problem = storeProblem(store);

  if (problem) {
    const { title, body, code } = words(problem);
    return (
      <Notice tone="warning" title={title}>
        <p>{body}</p>
        {code && <p className="text-xs"><TLatin text={(vars) => t('plugins.page.errorCode', vars)} values={{ code }} /></p>}
      </Notice>
    );
  }
  if (!copyFailed(store)) return null;
  return (
    <Notice tone="warning" title={t('plugins.stores.copy.failedTitle')}>
      {pluginErrorKeyOf(store.sync.error) && <p>{words(store.sync.error).body}</p>}
      <p>{t(store.catalog_ready === false ? 'plugins.stores.copy.firstFailedBody' : 'plugins.stores.copy.failedBody')}</p>
    </Notice>
  );
}

function UpdateNotice({ provider, store, packagePath }: StoreNoticeProps) {
  const { t } = useTranslation();
  const { guide } = usePluginGuide(provider, useGuideParams(provider));
  const { latest_version: latest, connector_version: installed } = store;
  return (
    <Notice
      tone="info"
      title={t('plugins.stores.update.title')}
      action={<DownloadLink path={packagePath} size="sm" variant="outline">{t('plugins.stores.download.latest')}</DownloadLink>}
    >
      {latest && installed && <p><TLatin text={(vars) => t('plugins.stores.update.versions', vars)} values={{ latest, installed }} /></p>}
      {guide?.update && <GuideList items={guide.update} className="space-y-1.5" />}
    </Notice>
  );
}
