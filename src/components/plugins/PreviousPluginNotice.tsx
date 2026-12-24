/**
 * Shown in the RESPOK build when a connected store still runs the previous
 * (Iran-named) build of the plugin (`plugin_edition: 'previous'` from the
 * connections API). That build keeps working, but receives no updates from
 * this platform: the owner installs this platform's plugin, which can sit
 * beside the old one, and pairs again. The Iran build never shows it (there
 * the previous build is the current one).
 */
import { DownloadLink } from '@/features/plugins/stores/PackageDownload';
import { Notice } from '@/features/plugins/ui';
import { useTranslation } from '@/i18n';
import { runsPreviousBuild } from './pluginDownloads';

export function PreviousPluginNotice({ pluginEdition, downloadPath }: { pluginEdition?: string | null; downloadPath: string }) {
  const { t } = useTranslation();
  if (!runsPreviousBuild(pluginEdition)) return null;
  return (
    <div data-previous-plugin-notice="">
      <Notice
        tone="warning"
        title={t('plugins.previousEdition.title')}
        action={<DownloadLink path={downloadPath} size="sm" variant="outline">{t('plugins.previousEdition.download')}</DownloadLink>}
      >
        <p>{t('plugins.previousEdition.body')}</p>
      </Notice>
    </div>
  );
}
