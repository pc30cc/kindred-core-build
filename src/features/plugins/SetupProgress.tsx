/** Where someone is between "not installed" and "ready", until it is connected. */
import { Check } from 'lucide-react';
import { Panel } from '@/features/calls/callCenterUi';
import { useTranslation } from '@/i18n';
import type { PluginCatalogItem } from '@/lib/plugins-api';
import { cn } from '@/lib/utils';
import { pluginKindOf } from './panel';
import { usePluginNames } from './pluginNames';

export function SetupProgress({ plugin }: { plugin: PluginCatalogItem }) {
  const { t } = useTranslation();
  const { nameOf } = usePluginNames();
  const isStore = pluginKindOf(plugin) === 'store';
  // A store is installed and connected on the shop's own site: what was done
  // there is not known here until it is connected.
  const now = plugin.state === 'setup' ? 1 : 0;
  const steps = [t(isStore ? 'plugins.flow.installOnSite' : 'plugins.flow.install'), t('plugins.flow.connect'), t('plugins.flow.ready')];
  const hint = isStore ? 'plugins.flow.hint.store' : now === 0 ? 'plugins.flow.hint.install' : 'plugins.flow.hint.connect';

  return (
    <Panel className="space-y-4 sm:p-5">
      <ol aria-label={t('plugins.flow.label')} className="grid grid-cols-3 gap-2">
        {steps.map((step, index) => {
          const done = index < now;
          const current = index === now;
          return (
            <li key={step} aria-current={current ? 'step' : undefined} className="relative flex flex-col items-center gap-2 text-center">
              {index > 0 && (
                <span
                  aria-hidden
                  className={cn('absolute end-1/2 top-4 me-5 h-px w-[calc(100%-2rem)]', index <= now ? 'bg-success/50' : 'bg-border')}
                />
              )}
              <span
                aria-hidden
                className={cn(
                  'flex h-8 w-8 items-center justify-center rounded-full text-sm font-semibold ring-1',
                  done && 'bg-success/10 text-success ring-success/30',
                  current && 'bg-primary text-primary-foreground ring-primary',
                  !done && !current && 'bg-muted/60 text-muted-foreground ring-border',
                )}
              >
                {done ? <Check className="h-4 w-4" /> : index + 1}
              </span>
              <span className={cn('text-xs leading-snug sm:text-sm', current ? 'font-semibold text-foreground' : 'text-muted-foreground')}>
                {step}
                {(done || current) && <span className="sr-only"> ({t(done ? 'plugins.flow.done' : 'plugins.flow.current')})</span>}
              </span>
            </li>
          );
        })}
      </ol>
      <p className="text-center text-sm leading-relaxed text-muted-foreground">{t(hint, { name: nameOf(plugin.id) })}</p>
    </Panel>
  );
}
