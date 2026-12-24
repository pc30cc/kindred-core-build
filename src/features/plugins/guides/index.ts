/**
 * Loads one plugin's set-up guide in one language (see ./types.ts), with the
 * brand's and the page's tokens filled in.
 */
import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from '@/i18n';
import type { Locale } from '@/i18n/config';
import { fillBrandTokens, useBrandTokens } from '@/lib/brand';
import { GUIDE_PLUGIN_IDS, type GuidePluginId, type PluginGuide, type PluginGuideParams } from './types';

type GuideModule = { default: PluginGuide };

export const GUIDE_LOADERS: Record<Locale, Record<GuidePluginId, () => Promise<GuideModule>>> = {
  en: {
    telegram: () => import('./en/telegram'),
    bale: () => import('./en/bale'),
    whatsapp: () => import('./en/whatsapp'),
    instagram: () => import('./en/instagram'),
    x: () => import('./en/x'),
    gmail: () => import('./en/gmail'),
    yahoomail: () => import('./en/yahoomail'),
    woocommerce: () => import('./en/woocommerce'),
    whmcs: () => import('./en/whmcs'),
    opencart: () => import('./en/opencart'),
  },
  fa: {
    telegram: () => import('./fa/telegram'),
    bale: () => import('./fa/bale'),
    whatsapp: () => import('./fa/whatsapp'),
    instagram: () => import('./fa/instagram'),
    x: () => import('./fa/x'),
    gmail: () => import('./fa/gmail'),
    yahoomail: () => import('./fa/yahoomail'),
    woocommerce: () => import('./fa/woocommerce'),
    whmcs: () => import('./fa/whmcs'),
    opencart: () => import('./fa/opencart'),
  },
  tr: {
    telegram: () => import('./tr/telegram'),
    bale: () => import('./tr/bale'),
    whatsapp: () => import('./tr/whatsapp'),
    instagram: () => import('./tr/instagram'),
    x: () => import('./tr/x'),
    gmail: () => import('./tr/gmail'),
    yahoomail: () => import('./tr/yahoomail'),
    woocommerce: () => import('./tr/woocommerce'),
    whmcs: () => import('./tr/whmcs'),
    opencart: () => import('./tr/opencart'),
  },
};

export function hasGuide(pluginId: string): pluginId is GuidePluginId {
  return (GUIDE_PLUGIN_IDS as readonly string[]).includes(pluginId);
}

/** Every text of a guide with its tokens filled. */
export function fillGuide<T>(value: T, fill: (text: string) => string): T {
  if (typeof value === 'string') return fill(value) as T;
  if (Array.isArray(value)) return value.map((item) => fillGuide(item, fill)) as T;
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, fillGuide(item, fill)])) as T;
  }
  return value;
}

export function usePluginGuide(pluginId: string, params: PluginGuideParams = {}) {
  const { locale } = useTranslation();
  const brand = useBrandTokens(locale);
  const query = useQuery({
    queryKey: ['plugin-guide', pluginId, locale],
    queryFn: async () => (await GUIDE_LOADERS[locale][pluginId as GuidePluginId]()).default,
    enabled: hasGuide(pluginId),
    staleTime: Infinity,
    gcTime: Infinity,
    retry: 1,
  });

  const paramsKey = JSON.stringify(params);
  const guide = useMemo(() => {
    if (!query.data) return null;
    const extra = Object.entries(JSON.parse(paramsKey) as Record<string, string>);
    return fillGuide(query.data, (text) =>
      extra.reduce((filled, [name, value]) => filled.split(`{{${name}}}`).join(value), fillBrandTokens(text, brand)),
    );
  }, [query.data, paramsKey, brand]);

  return { guide, isLoading: query.isLoading, isError: query.isError, retry: () => void query.refetch() };
}
