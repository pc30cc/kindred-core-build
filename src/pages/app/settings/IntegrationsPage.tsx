/**
 * Setup & Integrations: how the chat gets onto a website or store, and what
 * else the workspace can connect.
 *
 * The Workspace ID is `workspaces.id`, which the widget loader reads as
 * `data-workspace-id`, and the snippet comes from the helper the Widget page
 * uses, so the two never differ. What is said here about a plugin is the
 * catalogue's own answer and leads to that plugin's page.
 */
import { useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Check, Code2, Copy, Download, ExternalLink, Puzzle } from 'lucide-react';
import { EmbedCodeReady } from '@/components/app/widget/EmbedCodeReady';
import { PluginLogo } from '@/components/plugins/PluginLogo';
import { WORDPRESS_CHAT_ZIP } from '@/components/plugins/pluginDownloads';
import { Button } from '@/components/ui/button';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription,
} from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { byDisplayOrder } from '@/features/plugins/display';
import { usePluginNames } from '@/features/plugins/pluginNames';
import { CopyField, Notice, StateChip } from '@/features/plugins/ui';
import { usePluginCatalog } from '@/features/plugins/usePlugins';
import { useEdition } from '@/hooks/useEdition';
import { useWidgetPlatformPublicSettings } from '@/hooks/useWidgetPlatformSettings';
import { useCurrentWorkspace, useWorkspacePath } from '@/hooks/useWorkspace';
import { useTranslation, type TranslationKey } from '@/i18n';
import type { PluginCatalogItem } from '@/lib/plugins-api';
import { toast } from '@/lib/toast';
import { buildWidgetEmbedSnippet, resolveWidgetUrls } from '@/lib/widgetEmbed';
import { ErrorState } from '@/pages/app/billing/shared';
import { isChannelAllowedInEdition } from '../../../../shared/edition';

/** Where the snippet is pasted. A store's id is also its plugin's. */
interface Platform {
  id: string;
  name: string;
  steps: readonly TranslationKey[];
  docsUrl?: string;
  /** Our plugin that places the chat there, with nothing to connect in the panel. */
  chatPlugin?: { zip: string; steps: readonly TranslationKey[] };
}

const PLATFORMS: readonly Platform[] = [
  {
    id: 'html',
    name: 'HTML',
    steps: ['integrationsPage.html.step1', 'integrationsPage.html.step2', 'integrationsPage.html.step3'],
  },
  {
    id: 'wordpress',
    name: 'WordPress',
    steps: [
      'integrationsPage.wordpress.step1',
      'integrationsPage.wordpress.step2',
      'integrationsPage.wordpress.step3',
      'integrationsPage.wordpress.step4',
    ],
    docsUrl: 'https://wordpress.org/documentation/article/customizer/',
    chatPlugin: {
      zip: WORDPRESS_CHAT_ZIP,
      steps: [
        'integrationsPage.wordpress.plugin.step1',
        'integrationsPage.wordpress.plugin.step2',
        'integrationsPage.wordpress.plugin.step3',
      ],
    },
  },
  {
    id: 'shopify',
    name: 'Shopify',
    steps: [
      'integrationsPage.shopify.step1',
      'integrationsPage.shopify.step2',
      'integrationsPage.shopify.step3',
      'integrationsPage.shopify.step4',
    ],
    docsUrl: 'https://help.shopify.com/en/manual/online-store/themes/theme-structure/extend/code',
  },
  {
    id: 'prestashop',
    name: 'PrestaShop',
    steps: ['integrationsPage.prestashop.step1', 'integrationsPage.prestashop.step2', 'integrationsPage.prestashop.step3'],
  },
  {
    id: 'woocommerce',
    name: 'WooCommerce',
    steps: [
      'integrationsPage.woocommerce.step1',
      'integrationsPage.woocommerce.step2',
      'integrationsPage.woocommerce.step3',
      'integrationsPage.woocommerce.step4',
    ],
    docsUrl: 'https://woocommerce.com/document/',
  },
  {
    id: 'opencart',
    name: 'OpenCart',
    steps: ['integrationsPage.opencart.step1', 'integrationsPage.opencart.step2', 'integrationsPage.opencart.step3'],
  },
  {
    id: 'whmcs',
    name: 'WHMCS',
    steps: ['integrationsPage.whmcs.step1', 'integrationsPage.whmcs.step2', 'integrationsPage.whmcs.step3'],
    docsUrl: 'https://docs.whmcs.com/Custom_Header_Output_Hooks',
  },
];

const TILE =
  'group flex min-w-0 items-center gap-3 rounded-xl border border-border/60 bg-card px-3.5 py-3 text-start transition-all ' +
  'hover:border-primary/40 hover:bg-accent/40 hover:shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

export default function SettingsIntegrationsPage() {
  const { t } = useTranslation();
  const workspace = useCurrentWorkspace();
  const { edition } = useEdition();
  const platformQuery = useWidgetPlatformPublicSettings();
  const platformWidget = platformQuery.data;
  const catalog = usePluginCatalog(workspace?.id);
  const [installing, setInstalling] = useState<Platform | null>(null);

  const urls = useMemo(() => resolveWidgetUrls(platformWidget, window.location.origin), [platformWidget]);
  const snippet = useMemo(
    () => buildWidgetEmbedSnippet(urls, {
      variant: 'window',
      workspaceId: workspace?.id,
      headerComment: platformWidget?.embed_header_comment,
      footerComment: platformWidget?.embed_footer_comment,
    }),
    [urls, workspace?.id, platformWidget?.embed_header_comment, platformWidget?.embed_footer_comment],
  );

  /** What has a page to open: a plugin that is only announced is on the Plugins page alone. */
  const plugins = useMemo(
    () => (catalog.data ?? [])
      .filter((plugin) => plugin.state !== 'coming_soon' && isChannelAllowedInEdition(plugin.id, edition))
      .sort(byDisplayOrder),
    [catalog.data, edition],
  );

  if (!workspace) {
    return <div className="p-8 text-center text-muted-foreground">{t('common.loading')}</div>;
  }

  return (
    <div className="space-y-10 animate-fade-in pb-12">
      <h1 className="text-2xl font-semibold text-foreground">{t('integrationsPage.title')}</h1>

      <CopyField label={t('integrationsPage.websiteId')} value={workspace.id} hint={t('integrationsPage.websiteIdHint')} />

      <section className="flex flex-col gap-3 rounded-xl border border-border/60 bg-card/40 p-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
            <Code2 className="h-5 w-5" aria-hidden />
          </div>
          <div>
            <p className="text-sm font-semibold text-foreground">{t('integrationsPage.chatbox')}</p>
            <p className="text-xs text-muted-foreground">{t('integrationsPage.chatboxDesc')}</p>
          </div>
        </div>
        <Button onClick={() => setInstalling(PLATFORMS[0])} className="self-start sm:self-auto">
          {t('integrationsPage.chatboxCta')}
        </Button>
      </section>

      <section className="space-y-3">
        <SectionTitle title={t('integrationsPage.groups.website')} hint={t('integrationsPage.groups.websiteDesc')} />
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {PLATFORMS.map((platform) => (
            <button key={platform.id} type="button" onClick={() => setInstalling(platform)} className={TILE}>
              <PluginLogo id={platform.id} size="sm" />
              <span className="min-w-0 flex-1 text-sm font-medium text-foreground">{platform.name}</span>
              <ArrowRight className="h-4 w-4 shrink-0 text-muted-foreground rtl:rotate-180" aria-hidden />
            </button>
          ))}
        </div>
      </section>

      <PluginTiles
        plugins={plugins}
        loaded={!!catalog.data}
        failed={catalog.isError}
        onRetry={() => void catalog.refetch()}
      />

      <Dialog open={!!installing} onOpenChange={(open) => !open && setInstalling(null)}>
        <DialogContent className="max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-2xl overflow-y-auto rounded-lg">
          {installing && (
            <InstallGuide
              platform={installing}
              workspaceId={workspace.id}
              plugin={plugins.find((plugin) => plugin.id === installing.id)}
              // The code is offered once the platform's address is known.
              snippet={<EmbedCodeReady urls={urls} query={platformQuery}><Snippet code={snippet} /></EmbedCodeReady>}
              onLeave={() => setInstalling(null)}
            />
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function SectionTitle({ title, hint }: { title: string; hint: string }) {
  return (
    <div>
      <h2 className="text-base font-semibold text-foreground">{title}</h2>
      <p className="mt-0.5 text-sm text-muted-foreground">{hint}</p>
    </div>
  );
}

function PluginTiles({ plugins, loaded, failed, onRetry }: {
  plugins: readonly PluginCatalogItem[];
  loaded: boolean;
  failed: boolean;
  onRetry: () => void;
}) {
  const { t } = useTranslation();
  const wsPath = useWorkspacePath();
  const { nameOf } = usePluginNames();

  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <SectionTitle title={t('plugins.title')} hint={t('plugins.subtitle')} />
        <Button asChild size="sm" variant="outline">
          <Link to={wsPath('/plugins')}>{t('plugins.page.back')}</Link>
        </Button>
      </div>
      {!loaded && failed ? (
        <ErrorState message={t('plugins.list.loadFailed')} retryLabel={t('plugins.list.retry')} onRetry={onRetry} />
      ) : (
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3" aria-busy={!loaded}>
          {!loaded && Array.from({ length: 6 }, (_, index) => <Skeleton key={index} className="h-[62px] rounded-xl" />)}
          {plugins.map((plugin) => (
            <Link key={plugin.id} to={wsPath(`/plugins/${plugin.id}`)} data-plugin-tile={plugin.id} className={TILE}>
              <PluginLogo id={plugin.id} size="sm" />
              <span className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-3 gap-y-1">
                <span className="text-sm font-medium text-foreground">{nameOf(plugin.id)}</span>
                <StateChip state={plugin.state} />
              </span>
            </Link>
          ))}
        </div>
      )}
    </section>
  );
}

/** The way in for one platform: its plugin when there is one, and the snippet by hand. */
function InstallGuide({ platform, workspaceId, plugin, snippet, onLeave }: {
  platform: Platform;
  workspaceId: string;
  plugin: PluginCatalogItem | undefined;
  snippet: ReactNode;
  onLeave: () => void;
}) {
  const { t } = useTranslation();
  const wsPath = useWorkspacePath();

  return (
    <>
      <DialogHeader className="text-start">
        <DialogTitle className="flex items-center gap-3">
          <PluginLogo id={platform.id} size="sm" />
          <span>{t('integrationsPage.installOn')} {platform.name}</span>
        </DialogTitle>
        <DialogDescription>{t('integrationsPage.installDesc')}</DialogDescription>
      </DialogHeader>

      {plugin && (
        <>
          <Notice
            icon={Puzzle}
            title={(
              <span className="flex flex-wrap items-center gap-2">
                {t('integrationsPage.pluginCta.title', { name: platform.name })}
                <StateChip state={plugin.state} />
              </span>
            )}
            action={(
              <Button asChild size="sm">
                <Link to={wsPath(`/plugins/${plugin.id}`)} onClick={onLeave}>{t('integrationsPage.pluginCta.button')}</Link>
              </Button>
            )}
          >
            <p>{t('integrationsPage.pluginCta.text')}</p>
          </Notice>
          <p className="text-xs font-medium text-muted-foreground">{t('integrationsPage.pluginCta.manual')}</p>
        </>
      )}

      {platform.chatPlugin && (
        <>
          <Notice
            icon={Puzzle}
            title={t('integrationsPage.wordpress.plugin.title')}
            action={(
              <Button asChild size="sm" className="gap-1.5">
                <a href={platform.chatPlugin.zip} download>
                  <Download className="h-3.5 w-3.5" aria-hidden />
                  {t('integrationsPage.wordpress.plugin.download')}
                </a>
              </Button>
            )}
          >
            <p>{t('integrationsPage.wordpress.plugin.text')}</p>
          </Notice>
          <Steps steps={platform.chatPlugin.steps} />
          <CopyField label={t('integrationsPage.websiteId')} value={workspaceId} />
          <p className="text-xs font-medium text-muted-foreground">{t('integrationsPage.pluginCta.manual')}</p>
        </>
      )}

      <Steps steps={platform.steps} />

      {snippet}

      {platform.docsUrl && (
        <a
          href={platform.docsUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1.5 justify-self-start text-xs text-primary hover:underline"
        >
          <ExternalLink className="h-3 w-3" aria-hidden />
          {t('integrationsPage.officialDocs')}
        </a>
      )}
    </>
  );
}

function Steps({ steps }: { steps: readonly TranslationKey[] }) {
  const { t } = useTranslation();
  return (
    <ol className="space-y-2 text-sm">
      {steps.map((step, index) => (
        <li key={step} className="flex gap-3">
          <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-primary/10 text-[11px] font-semibold text-primary">
            {index + 1}
          </span>
          <span className="min-w-0 text-muted-foreground [overflow-wrap:anywhere]">{t(step)}</span>
        </li>
      ))}
    </ol>
  );
}

function Snippet({ code }: { code: string }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      toast.error(t('plugins.field.copyFailed'));
    }
  };

  return (
    <div className="min-w-0 space-y-1.5">
      <div className="flex items-center justify-between gap-3">
        <span className="text-xs font-medium text-foreground">{t('integrationsPage.snippet')}</span>
        <Button type="button" size="sm" variant="outline" onClick={() => void copy()} className="h-8 gap-1.5 text-xs">
          {copied ? <Check className="h-3 w-3" aria-hidden /> : <Copy className="h-3 w-3" aria-hidden />}
          <span aria-live="polite">{t(copied ? 'common.copied' : 'common.copy')}</span>
        </Button>
      </div>
      <pre dir="ltr" data-latin-digits className="max-h-64 overflow-auto rounded-lg border border-border/50 bg-muted/30 p-3 text-[11px] leading-relaxed text-foreground">
        <code>{code}</code>
      </pre>
    </div>
  );
}
