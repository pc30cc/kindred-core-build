/** WHMCS: our addon on the company's own server. Every answer is read there when a customer asks. */
import { PackageDownload } from '@/features/plugins/stores/PackageDownload';
import { StorePanel, type StorePanelProps } from '@/features/plugins/stores/StorePanel';
import { useTranslation } from '@/i18n';
import { COMMERCE_PLUGIN_DOWNLOADS } from './pluginDownloads';

const PACKAGE = COMMERCE_PLUGIN_DOWNLOADS.whmcsZip;

export function WhmcsConfigPanel(props: StorePanelProps) {
  const { t } = useTranslation();
  return (
    <StorePanel
      {...props}
      provider="whmcs"
      packageFor={() => PACKAGE}
      slots={{
        download: <PackageDownload path={PACKAGE} version={props.plugin?.version}>{t('plugins.whmcs.download')}</PackageDownload>,
      }}
    />
  );
}
