/**
 * Workspace plugin detail — a full page (never a dialog).
 *
 * Availability is decided by the server (platform state + plan entitlement);
 * this page only reflects it. Installing happens here too, so the marketplace
 * card is a pure navigation surface.
 */

import { useMemo } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useActiveWorkspace } from '@/hooks/useWorkspace';
import { useTranslation } from '@/i18n';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { ReadPending } from '@/components/common/ReadPending';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { toast } from '@/hooks/use-toast';
import { pluginsApi } from '@/lib/plugins-api';
import { pluginName } from '@/lib/pluginName';
import { TelegramConfigPanel } from '@/components/plugins/TelegramConfigPanel';
import { WooCommerceConfigPanel } from '@/components/plugins/WooCommerceConfigPanel';
import { WhmcsConfigPanel } from '@/components/plugins/WhmcsConfigPanel';
import { OpenCartConfigPanel } from '@/components/plugins/OpenCartConfigPanel';
import { GmailConfigPanel } from '@/components/plugins/GmailConfigPanel';
import { YahooConfigPanel } from '@/components/plugins/YahooConfigPanel';
import { PluginLogo } from '@/components/plugins/PluginLogo';
import { findBotProvider } from '../../../shared/channels/botProviders';

import { ArrowLeft, ArrowRight, Lock, Plug, Trash2, Wrench } from 'lucide-react';

export default function PluginDetailPage() {
  const { t, dir } = useTranslation();
  const { pluginId = '', slug = '' } = useParams();
  const navigate = useNavigate();
  const { workspace } = useActiveWorkspace();
  const workspaceId = workspace?.id ?? '';
  const qc = useQueryClient();
  const BackIcon = dir === 'rtl' ? ArrowRight : ArrowLeft;

  const catalog = useQuery({
    queryKey: ['plugins', 'catalog', workspaceId],
    queryFn: () => pluginsApi.catalog(workspaceId),
    enabled: !!workspaceId,
  });
  const { data } = catalog;

  const item = useMemo(
    () => (data?.items ?? []).find((p) => p.id === pluginId) ?? null,
    [data, pluginId],
  );

  const install = useMutation({
    mutationFn: () => pluginsApi.install(workspaceId, pluginId),
    onSuccess: () => {
      toast({ title: t('plugins.badge.installed') });
      qc.invalidateQueries({ queryKey: ['plugins'] });
    },
    onError: (err: Error) =>
      toast({ variant: 'destructive', title: t('plugins.error.generic'), description: err?.message }),
  });

  const uninstall = useMutation({
    mutationFn: () => pluginsApi.uninstall(workspaceId, pluginId),
    onSuccess: () => {
      toast({ title: t('plugins.telegram.disconnected', { provider: name }) });
      qc.invalidateQueries({ queryKey: ['plugins'] });
      navigate(`/${slug}/plugins`);
    },
    onError: (err: Error) =>
      toast({ variant: 'destructive', title: t('plugins.error.generic'), description: err?.message }),
  });

  const descKey = `plugins.${pluginId}.description`;
  const name = pluginName(t, pluginId);
  const description = t(descKey as never) === descKey ? '' : t(descKey as never);

  if (!data) {
    return (
      <div className="mx-auto w-full max-w-5xl space-y-4 p-4 md:p-6">
        <ReadPending
          query={catalog}
          skeleton={(
            <>
              <Skeleton className="h-10 w-48" />
              <Skeleton className="h-72 rounded-xl" />
            </>
          )}
        />
      </div>
    );
  }

  if (!item) {
    return (
      <div className="mx-auto w-full max-w-5xl p-4 md:p-6">
        <Card className="p-10 text-center text-sm text-muted-foreground">
          {t('plugins.error.unknown_plugin')}
        </Card>
      </div>
    );
  }

  const comingSoon = item.status === 'coming_soon' || item.rolloutStatus === 'coming_soon';
  const locked = !item.planAllowed;
  // Bale has no bot-profile API, so the branding tab would be a dead end there.
  const supportsBotProfile = findBotProvider(pluginId ?? '')?.supportsBotProfile !== false;
  const blocked = comingSoon || locked || item.maintenanceMode || !item.installable;

  return (
    <div className="mx-auto w-full max-w-5xl space-y-6 p-4 md:p-6">
      <Button asChild variant="ghost" size="sm" className="-ms-2">
        <Link to={`/${slug}/plugins`}>
          <BackIcon className="me-1.5 h-4 w-4" />
          {t('plugins.title')}
        </Link>
      </Button>

      <header data-page-hero="plugin" className="relative flex flex-wrap items-start gap-4 overflow-hidden rounded-2xl border border-border/60 bg-gradient-to-br from-primary/10 via-primary/5 to-transparent p-6">
        <div className="pointer-events-none absolute -top-16 -end-16 h-56 w-56 rounded-full bg-primary/20 blur-3xl" />
        <div className="relative">
          <PluginLogo id={item.id} />
        </div>

        <div data-hero-body className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-semibold">{name}</h1>
            {item.installed && <Badge variant="secondary">{t('plugins.badge.installed')}</Badge>}
            {comingSoon && <Badge variant="outline">{t('plugins.badge.comingSoon')}</Badge>}
            {item.rolloutStatus === 'beta' && <Badge variant="outline">{t('plugins.badge.beta')}</Badge>}
            {item.maintenanceMode && (
              <Badge variant="outline" className="gap-1">
                <Wrench className="h-3 w-3" />{t('plugins.badge.maintenance')}
              </Badge>
            )}
            {locked && !comingSoon && (
              <Badge variant="outline" className="gap-1">
                <Lock className="h-3 w-3" />{t('plugins.badge.planLocked')}
              </Badge>
            )}
          </div>
          <p className="mt-1 text-sm text-muted-foreground">{description}</p>
        </div>
        {/* On a phone the button takes a line of its own: beside the text it left the text a column of a word per line. */}
        <div data-hero-tools className="flex w-full items-center gap-2 sm:w-auto">
          {item.installed ? (
            <Button
              variant="ghost"
              disabled={uninstall.isPending}
              onClick={() => {
                if (window.confirm(t('plugins.confirmUninstall', { name }))) uninstall.mutate();
              }}
            >
              <Trash2 className="me-1.5 h-4 w-4" />
              {t('plugins.action.uninstall')}
            </Button>
          ) : (
            <Button disabled={blocked || install.isPending} onClick={() => install.mutate()}>
              {t('plugins.action.install')}
            </Button>
          )}
        </div>
      </header>

      {blocked && (
        <Card className="border-amber-500/40 bg-amber-500/5 p-4 text-sm">
          {t(
            (comingSoon
              ? 'plugins.badge.comingSoon'
              : locked
                ? 'plugins.error.plan_locked'
                : item.maintenanceMode
                  ? 'plugins.error.maintenance_mode'
                  : 'plugins.error.not_installable') as never,
          )}
        </Card>
      )}

      {(pluginId === 'telegram' || pluginId === 'bale' || pluginId === 'whatsapp' || pluginId === 'instagram' || pluginId === 'x') && !blocked ? (
        <Tabs defaultValue="connection" className="space-y-4" dir={dir}>
          {/* The strip scrolls in its own place, never the page with it. */}
          <TabsList className="max-w-full justify-start overflow-x-auto [scrollbar-width:none]">
            <TabsTrigger value="connection">{t('plugins.tab.connection')}</TabsTrigger>
            {supportsBotProfile && <TabsTrigger value="branding">{t('plugins.tab.branding')}</TabsTrigger>}
            <TabsTrigger value="messages">{t('plugins.tab.messages')}</TabsTrigger>
            <TabsTrigger value="menu">{t('plugins.tab.menu')}</TabsTrigger>
          </TabsList>
          <TabsContent value="connection">
            <TelegramConfigPanel workspaceId={workspaceId} section="connection" provider={pluginId as 'telegram' | 'bale' | 'whatsapp' | 'instagram' | 'x'} />
          </TabsContent>
          {supportsBotProfile && (
            <TabsContent value="branding">
              <TelegramConfigPanel workspaceId={workspaceId} section="branding" provider={pluginId as 'telegram' | 'bale' | 'whatsapp' | 'instagram' | 'x'} />
            </TabsContent>
          )}
          <TabsContent value="messages">
            <TelegramConfigPanel workspaceId={workspaceId} section="messages" provider={pluginId as 'telegram' | 'bale' | 'whatsapp' | 'instagram' | 'x'} />
          </TabsContent>
          <TabsContent value="menu">
            <TelegramConfigPanel workspaceId={workspaceId} section="menu" provider={pluginId as 'telegram' | 'bale' | 'whatsapp' | 'instagram' | 'x'} />
          </TabsContent>


        </Tabs>
      ) : pluginId === 'woocommerce' && !blocked ? (
        <WooCommerceConfigPanel workspaceId={workspaceId} />
      ) : pluginId === 'whmcs' && !blocked ? (
        <WhmcsConfigPanel workspaceId={workspaceId} />
      ) : pluginId === 'opencart' && !blocked ? (
        <OpenCartConfigPanel workspaceId={workspaceId} />
      ) : pluginId === 'gmail' && !blocked ? (
        <GmailConfigPanel workspaceId={workspaceId} />
      ) : pluginId === 'yahoomail' && !blocked ? (
        <YahooConfigPanel workspaceId={workspaceId} />
      ) : (
        !blocked && (
          <Card className="p-10 text-center text-sm text-muted-foreground">
            {t('plugins.noSettings')}
          </Card>
        )
      )}
    </div>
  );
}
