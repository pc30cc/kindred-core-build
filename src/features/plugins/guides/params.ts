/**
 * The tokens a plugin's guide is filled with beside the brand's: the names
 * its package carries in the shop's own admin, and this panel's address.
 */
import { useMemo } from 'react';
import { useTranslation } from '@/i18n';
import type { Locale } from '@/i18n/config';
import { COMMERCE_PLUGIN_DOWNLOADS, COMMERCE_PLUGIN_NAMES } from '@/components/plugins/pluginDownloads';
import type { PluginGuideParams } from './types';

export function guideParamsOf(pluginId: string, locale: Locale): PluginGuideParams {
  switch (pluginId) {
    case 'woocommerce':
      return {
        appUrl: window.location.origin,
        label: COMMERCE_PLUGIN_NAMES.wooCommerce[locale],
        labelLatin: COMMERCE_PLUGIN_NAMES.wooCommerce.en,
      };
    case 'whmcs':
      return {
        label: COMMERCE_PLUGIN_NAMES.whmcs[locale],
        addon: COMMERCE_PLUGIN_NAMES.whmcsAddon,
        folder: COMMERCE_PLUGIN_DOWNLOADS.whmcsAddonDir,
      };
    case 'opencart':
      return {
        label: COMMERCE_PLUGIN_NAMES.openCart[locale],
        labelLatin: COMMERCE_PLUGIN_NAMES.openCart.en,
        module: COMMERCE_PLUGIN_NAMES.openCartModule[locale],
        code: COMMERCE_PLUGIN_DOWNLOADS.openCartCode,
      };
    default:
      return {};
  }
}

export function useGuideParams(pluginId: string): PluginGuideParams {
  const { locale } = useTranslation();
  return useMemo(() => guideParamsOf(pluginId, locale), [pluginId, locale]);
}
