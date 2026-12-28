import { useTranslation } from '@/i18n';
import { SHIPS_IRAN_KIT } from '../../../shared/buildBrand';
import { internationalProviderDomains } from '../../../shared/widgetBridge';

// Use only the site's HTTPS home page. Never forward a draft, path, token or referrer.
function homePage(value: string) {
  if (!/^https:\/\/[a-z0-9.-]+(?:[/?#]|$)/i.test(value) || /[\\\s]/.test(value)) return null;
  try {
    const url = new URL(value);
    const host = url.hostname;
    if (url.username || url.password || url.port ||
        internationalProviderDomains.some(domain => host === domain || host.endsWith('.' + domain)) ||
        /(?:^|\.)tidiochat\.com$/.test(host) || host.length > 253 ||
        !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host) ||
        /\.(?:localhost|local|internal|lan|home|arpa|onion|test|invalid|example)$/.test(host)) return null;
    return url.origin + '/';
  } catch { return null; }
}

export function TidioCheck({ url }: { url: string }) {
  const { t } = useTranslation();
  const href = !SHIPS_IRAN_KIT && homePage(url);
  if (!href) return null;
  return <div className="basis-full space-y-1 text-xs">
    <a className="font-medium text-primary underline underline-offset-4" href={href}
      target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">
      {t('widgetBridge.single.checkTidio')} <bdi dir="ltr">{new URL(href).hostname}</bdi>
    </a>
    <p className="text-muted-foreground">{t('widgetBridge.single.checkTidioHint')}</p>
  </div>;
}
