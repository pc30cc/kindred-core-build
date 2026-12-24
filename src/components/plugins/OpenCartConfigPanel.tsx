/** OpenCart: one package for each version it runs on, and as many stores as the owner connects. */
import { PackageDownload } from '@/features/plugins/stores/PackageDownload';
import { StorePanel, type StorePanelProps } from '@/features/plugins/stores/StorePanel';
import { TLatin } from '@/features/aiModels/shared';
import { useTranslation } from '@/i18n';
import { COMMERCE_PLUGIN_DOWNLOADS } from './pluginDownloads';

const [FOR_4_1, FOR_3] = COMMERCE_PLUGIN_DOWNLOADS.openCartPackages;

export function OpenCartConfigPanel(props: StorePanelProps) {
  const { t } = useTranslation();
  return (
    <StorePanel
      {...props}
      provider="opencart"
      packageFor={(store) => (store.platform_version?.startsWith('3') ? FOR_3 : FOR_4_1).path}
      slots={{
        download: (
          <div className="space-y-2.5">
            {[FOR_4_1, FOR_3].map(({ opencart, path }) => (
              <PackageDownload key={path} path={path} version={props.plugin?.version}>
                <TLatin text={(vars) => t('plugins.opencart.download', vars)} values={{ version: opencart }} />
              </PackageDownload>
            ))}
            <p className="text-xs leading-relaxed text-muted-foreground">{t('plugins.opencart.downloadHint')}</p>
          </div>
        ),
      }}
    />
  );
}
