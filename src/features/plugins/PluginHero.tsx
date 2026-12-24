/**
 * The header of a plugin's page: who it is, what it is in this workspace,
 * and the control that fits its state (the switch, or Install).
 *
 * Its three direct children are the art theme's hooks
 * (src/themes/art/pages.css, "A plugin's header"): keep them direct.
 */
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { PluginLogo } from '@/components/plugins/PluginLogo';
import { TLatin } from '@/features/aiModels/shared';
import { StatusChip } from '@/features/calls/callCenterUi';
import { useTranslation } from '@/i18n';
import type { PluginCatalogItem } from '@/lib/plugins-api';
import { cannotSwitchOn, pluginKindOf } from './panel';
import { usePluginNames } from './pluginNames';
import { PluginSwitch } from './PluginSwitch';
import { StateChip } from './ui';

export function PluginHero({ plugin, workspaceId, installing, onInstall }: {
  plugin: PluginCatalogItem;
  workspaceId: string;
  installing: boolean;
  onInstall: () => void;
}) {
  const { t } = useTranslation();
  const { nameOf, descriptionOf } = usePluginNames();
  const { state, accounts } = plugin;
  const isStore = pluginKindOf(plugin) === 'store';
  const account = accounts.length === 1 ? accounts[0].label ?? accounts[0].name : null;

  return (
    <header
      data-page-hero="plugin"
      className="relative flex flex-wrap items-start gap-4 overflow-hidden rounded-2xl border border-border/60 bg-gradient-to-br from-primary/10 via-primary/5 to-transparent p-5 sm:p-6"
    >
      <div className="pointer-events-none absolute -end-16 -top-16 h-56 w-56 rounded-full bg-primary/20 blur-3xl" />
      <div className="relative">
        <PluginLogo id={plugin.id} size="lg" className="bg-card" />
      </div>

      <div data-hero-body className="relative min-w-0 flex-1 basis-56">
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
          <h1 tabIndex={-1} className="text-2xl font-semibold outline-none">{nameOf(plugin.id)}</h1>
          <StateChip state={state} />
          {plugin.rolloutStatus === 'beta' && <StatusChip>{t('plugins.card.beta')}</StatusChip>}
          {/* The version of the package the shop installs; the channels have none to compare. */}
          {isStore && (
            <span data-plugin-version className="text-xs text-muted-foreground">
              <TLatin text={({ version }) => t('plugins.page.version', { version })} values={{ version: plugin.version }} />
            </span>
          )}
        </div>
        <p className="mt-1.5 max-w-2xl text-sm leading-relaxed text-muted-foreground">{descriptionOf(plugin.id)}</p>
        {accounts.length > 0 && (
          <p className="mt-2 break-words text-sm font-medium text-foreground">
            {account ? (
              <TLatin text={({ account: value }) => t('plugins.card.connectedTo', { account: value })} values={{ account }} />
            ) : accounts.length > 1 ? (
              t('plugins.card.connectedStores', { count: accounts.length })
            ) : null}
          </p>
        )}
      </div>

      <div data-hero-tools className="relative flex items-center gap-2 self-center empty:hidden">
        {(state === 'active' || state === 'attention' || state === 'paused') && (
          <PluginSwitch workspaceId={workspaceId} pluginId={plugin.id} accounts={accounts} isStore={isStore} disabled={cannotSwitchOn(plugin)} />
        )}
        {state === 'available' && !isStore && (
          <Button onClick={onInstall} disabled={installing}>
            {installing && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}
            {t(installing ? 'plugins.install.busy' : 'plugins.install.action')}
          </Button>
        )}
      </div>
    </header>
  );
}
