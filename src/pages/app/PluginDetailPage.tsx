/**
 * One plugin of the workspace, from "what is it" to "switched off or removed"
 * — a full page, never a dialog.
 *
 * What it is here and whether it can be set up is the server's answer
 * (GET /api/plugins/catalog, shared/plugins/state.ts). This page draws what
 * every plugin shares: the header with its switch, the notice, the way from
 * installing to ready, the guide, the activity and removing. A plugin's own
 * panel draws its connection and its settings (features/plugins/panel.ts).
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ArrowLeft, ArrowRight } from 'lucide-react';
import { OpenCartConfigPanel } from '@/components/plugins/OpenCartConfigPanel';
import { PluginLogsTable } from '@/components/plugins/PluginLogsTable';
import { WhmcsConfigPanel } from '@/components/plugins/WhmcsConfigPanel';
import { WooCommerceConfigPanel } from '@/components/plugins/WooCommerceConfigPanel';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { hasGuide } from '@/features/plugins/guides';
import { MailboxPanel } from '@/features/plugins/mail/MailboxPanel';
import { UnsavedGuard } from '@/features/plugins/messaging/LeaveGuard';
import { MessagingPanel } from '@/features/plugins/messaging/MessagingPanel';
import { RefusalNotice } from '@/features/plugins/messaging/RefusalNotice';
import { isUnanswered } from '@/features/plugins/messaging/useBotConnect';
import { botStatusKey } from '@/features/plugins/messaging/useBotStatus';
import { BACK_TO_LIST, usePluginPlace } from '@/features/plugins/pagePlace';
import { canSetUp, pluginKindOf, pluginSectionsOf, type PluginPanelProps, type PluginSection } from '@/features/plugins/panel';
import { usePluginErrors } from '@/features/plugins/pluginErrors';
import { PluginGuideTab } from '@/features/plugins/PluginGuideTab';
import { PluginHero } from '@/features/plugins/PluginHero';
import { usePluginNames } from '@/features/plugins/pluginNames';
import { PluginStateNotice } from '@/features/plugins/PluginStateNotice';
import { RemovePlugin } from '@/features/plugins/RemovePlugin';
import { SetupProgress } from '@/features/plugins/SetupProgress';
import { Notice } from '@/features/plugins/ui';
import { useConsentReturn, type ConsentOutcome } from '@/features/plugins/useConsentReturn';
import { usePluginActions, usePluginCatalog } from '@/features/plugins/usePlugins';
import { useActiveWorkspace } from '@/hooks/useWorkspace';
import { useTranslation } from '@/i18n';
import type { PluginCatalogItem, TelegramStatus } from '@/lib/plugins-api';
import { toast } from '@/lib/toast';
import { isPluginConnected } from '../../../shared/plugins/state';
import { ErrorState } from './billing/shared';

export default function PluginDetailPage() {
  const { t, dir } = useTranslation();
  const { pluginId = '', slug = '' } = useParams();
  const { workspace } = useActiveWorkspace();
  const workspaceId = workspace?.id ?? '';
  const { data, isError, refetch } = usePluginCatalog(workspaceId);
  const plugin = data?.find((item) => item.id === pluginId);
  const BackIcon = dir === 'rtl' ? ArrowRight : ArrowLeft;
  const page = useRef<HTMLDivElement>(null);
  usePluginPlace(page, pluginId, plugin && isPluginConnected(plugin.state));

  return (
    <div ref={page} className="mx-auto w-full max-w-5xl space-y-6 animate-fade-in" dir={dir}>
      <Button asChild variant="ghost" size="sm" className="-ms-2">
        <Link to={`/${slug}/plugins`} state={BACK_TO_LIST}>
          <BackIcon className="h-4 w-4" aria-hidden />
          {t('plugins.page.back')}
        </Link>
      </Button>

      {plugin ? (
        // Another plugin's page is another page: nothing typed or open carries over.
        <PluginPage key={`${workspaceId}:${plugin.id}`} plugin={plugin} workspaceId={workspaceId} slug={slug} />
      ) : data ? (
        <Card className="p-10 text-center text-sm text-muted-foreground">{t('plugins.page.notFound')}</Card>
      ) : isError ? (
        <ErrorState message={t('plugins.list.loadFailed')} retryLabel={t('plugins.list.retry')} onRetry={() => void refetch()} />
      ) : (
        <div className="space-y-6" aria-busy>
          <Skeleton className="h-36 rounded-2xl" />
          <Skeleton className="h-72 rounded-xl" />
        </div>
      )}
    </div>
  );
}

function PluginPage({ plugin, workspaceId, slug }: { plugin: PluginCatalogItem; workspaceId: string; slug: string }) {
  const { t, dir } = useTranslation();
  const navigate = useNavigate();
  const { nameOf } = usePluginNames();
  const name = nameOf(plugin.id);
  const { words } = usePluginErrors(name);
  const { install, remove, refresh } = usePluginActions(workspaceId, plugin.id);

  // What the provider's own sign-in page came back with. It stays on the page
  // until it is tried again: a toast is gone before it is read.
  const [refusal, setRefusal] = useState<{ error: unknown } | null>(null);
  const client = useQueryClient();
  const onConsent = useCallback(
    async ({ error, pending }: ConsentOutcome) => {
      setRefusal(error === null ? null : { error });
      if (error === null && !pending) toast.success(t('plugins.page.connected', { name }));
      await refresh();
      // Only its answer got lost: the connect goes on, and its section follows it and says how it ends.
      const status = client.getQueryData<TelegramStatus>(botStatusKey(plugin.id, workspaceId));
      if (isUnanswered(error) && status?.connecting) setRefusal(null);
    },
    [client, refresh, t, name, plugin.id, workspaceId],
  );
  const finishing = useConsentReturn(onConsent);
  const [state, setState] = useState(plugin.state);
  if (state !== plugin.state) {
    setState(plugin.state);
    // It works after all: tried again elsewhere, or only the answer was lost.
    if (plugin.state === 'active') setRefusal(null);
  }

  const connected = isPluginConnected(plugin.state);
  const isStore = pluginKindOf(plugin) === 'store';
  const sections = pluginSectionsOf(plugin);
  const [section, openSection] = useSection(sections);
  const tabs = useCurrentInView(section, sections.length);
  const billingPath = `/${slug}/billing`;
  const settingUp = sections.includes('setup') && !connected;

  const panel: PluginPanelProps = { workspaceId, plugin, section: 'setup', canSetUp: canSetUp(plugin), finishing: finishing !== null, refused: refusal !== null, onChanged: refresh };

  const draw = (key: PluginSection) => {
    if (key === 'activity') return <PluginLogsTable pluginId={plugin.id} workspaceId={workspaceId} scope="workspace" />;
    if (key === 'guide') return <PluginGuideTab pluginId={plugin.id} workspaceId={workspaceId} showSteps={!settingUp} />;
    return (
      <div className="space-y-6">
        <PluginPanel {...panel} section={key} />
        {key === 'setup' && (connected || (plugin.installed && !isStore)) && (
          <RemovePlugin
            pluginId={plugin.id}
            state={plugin.state}
            removing={remove.isPending}
            onRemove={() => remove.mutateAsync(undefined, { onSuccess: () => navigate(`/${slug}/plugins`) })}
          />
        )}
      </div>
    );
  };

  return (
    <>
      <PluginHero plugin={plugin} workspaceId={workspaceId} installing={install.isPending} onInstall={() => install.mutate()} />

      {finishing && <Notice tone="info" busy title={t('plugins.page.connecting', { name })} />}
      {refusal && !finishing && <RefusalNotice refusal={words(refusal.error)} />}

      <PluginStateNotice
        plugin={plugin}
        workspaceId={workspaceId}
        billingPath={billingPath}
        onOpenConnection={section === 'setup' ? null : () => openSection('setup')}
      />

      {(plugin.state === 'available' || plugin.state === 'setup') && sections.length > 0 && <SetupProgress plugin={plugin} />}

      {sections.length > 1 ? (
        <Tabs value={section} onValueChange={(value) => openSection(value as PluginSection)} dir={dir} className="space-y-4">
          <TabsList ref={tabs} aria-label={t('plugins.section.label', { name })} className="scrollbar-hide w-full justify-start overflow-x-auto sm:w-auto">
            {sections.map((key) => (
              <TabsTrigger key={key} value={key}>
                {t(`plugins.section.${key === 'setup' && connected ? 'connection' : key}`)}
              </TabsTrigger>
            ))}
          </TabsList>
          {sections.map((key) => (
            // While it is being set up, what is typed there stays when the guide is looked at.
            <TabsContent key={key} value={key} forceMount={settingUp && key === 'setup' ? true : undefined} hidden={key !== section}>
              {draw(key)}
            </TabsContent>
          ))}
        </Tabs>
      ) : (
        hasGuide(plugin.id) && <PluginGuideTab pluginId={plugin.id} workspaceId={workspaceId} showSteps />
      )}
      {connected && pluginKindOf(plugin) === 'messaging' && <UnsavedGuard workspaceId={workspaceId} provider={plugin.id} />}
    </>
  );
}

/** The section in the address (`?tab=`), else the first one. */
function useSection(sections: readonly PluginSection[]): [PluginSection, (section: PluginSection) => void] {
  const [params, setParams] = useSearchParams();
  const wanted = sections.find((key) => key === params.get('tab'));
  const open = useCallback(
    (section: PluginSection) => {
      setParams(
        (current) => {
          const next = new URLSearchParams(current);
          if (section === sections[0]) next.delete('tab');
          else next.set('tab', section);
          return next;
        },
        { replace: true },
      );
    },
    [sections, setParams],
  );
  return [wanted ?? sections[0], open];
}

/**
 * On a phone the sections scroll sideways: the open one is brought into view,
 * and nothing but their list moves. Again when `count` changes: connecting
 * puts more of them before it.
 */
function useCurrentInView(section: PluginSection, count: number) {
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const tab = list.current?.querySelector('[data-state="active"]')?.getBoundingClientRect();
    if (!tab) return;
    const box = list.current.getBoundingClientRect();
    if (tab.left < box.left) list.current.scrollLeft -= box.left - tab.left;
    else if (tab.right > box.right) list.current.scrollLeft += tab.right - box.right;
  }, [section, count]);
  return list;
}

/** The plugin's own panel for one section. */
function PluginPanel(props: PluginPanelProps) {
  switch (pluginKindOf(props.plugin)) {
    case 'messaging':
      return <MessagingPanel {...props} />;
    case 'mail':
      return <MailboxPanel {...props} />;
    case 'store':
      if (props.plugin.id === 'woocommerce') return <WooCommerceConfigPanel {...props} />;
      if (props.plugin.id === 'whmcs') return <WhmcsConfigPanel {...props} />;
      if (props.plugin.id === 'opencart') return <OpenCartConfigPanel {...props} />;
      return null;
    default:
      return null;
  }
}
