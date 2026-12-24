/** WooCommerce: our plugin on the shop's WordPress, which asks for this panel's address. */
import { PackageDownload } from '@/features/plugins/stores/PackageDownload';
import { StorePanel, type StorePanelProps } from '@/features/plugins/stores/StorePanel';
import { CopyField } from '@/features/plugins/ui';
import { useTranslation } from '@/i18n';
import { COMMERCE_PLUGIN_DOWNLOADS } from './pluginDownloads';

const PACKAGE = COMMERCE_PLUGIN_DOWNLOADS.wooCommerceZip;

export function WooCommerceConfigPanel(props: StorePanelProps) {
  const { t } = useTranslation();
  return (
    <StorePanel
      {...props}
      provider="woocommerce"
      packageFor={() => PACKAGE}
      slots={{
        download: <PackageDownload path={PACKAGE} version={props.plugin?.version}>{t('plugins.woocommerce.download')}</PackageDownload>,
        address: <CopyField label={t('plugins.woocommerce.address')} value={window.location.origin} />,
      }}
    />
  );
}
