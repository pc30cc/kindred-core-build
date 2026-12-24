/**
 * Why a plugin cannot be connected, replaced or switched on now, and the
 * button that helps: the plans when one of them has it; our support when none
 * on sale does, and where only we can put it right. The rest passes by itself.
 */
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { useTranslation } from '@/i18n';
import { useBrandTokens } from '@/lib/brand';
import type { PluginCatalogItem } from '@/lib/plugins-api';
import { usePluginErrors } from './pluginErrors';
import { usePluginNames } from './pluginNames';
import { usePlansWith } from './usePlansWith';

const FOR_SUPPORT: readonly PluginCatalogItem['blockedReason'][] = ['disabled_by_platform', 'not_installable', 'not_configured'];

export function useBlockedReason(plugin: PluginCatalogItem, billingPath: string) {
  const { t, locale } = useTranslation();
  const { nameOf } = usePluginNames();
  const { words } = usePluginErrors(nameOf(plugin.id));
  const { supportEmail } = useBrandTokens(locale);
  const plans = usePlansWith()(plugin.planKeys);

  const askSupport: ReactNode = supportEmail && (
    <Button asChild variant="outline" size="sm">
      <a href={`mailto:${supportEmail}`}>{t('plugins.notice.contactSupport')}</a>
    </Button>
  );
  const getPlan: ReactNode = plans === null ? askSupport : (
    <Button asChild size="sm">
      <Link to={billingPath}>{t('plugins.notice.plans')}</Link>
    </Button>
  );

  const { blockedReason } = plugin;
  const planLocked = blockedReason === 'plan_locked';
  const said = blockedReason && words(blockedReason);
  return {
    /** The names of the plans that have it (usePlansWith). */
    plans,
    getPlan,
    askSupport,
    /** Null when nothing holds it back. */
    reason: said && {
      title: said.title,
      body: planLocked && plans === null ? t('plugins.notice.locked.bodyNoPlan') : said.body,
      remedy: planLocked ? getPlan : FOR_SUPPORT.includes(blockedReason) && askSupport,
    },
  };
}
