import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronDown } from 'lucide-react';
import { useTranslation, type TranslationKey } from '@/i18n';
import { useWorkspacePath } from '@/hooks/useWorkspace';
import { cn } from '@/lib/utils';
import { usePanelTheme } from '@/themes/usePanelTheme';
import { isArtFamilyTheme } from '../../../../shared/panelThemes';
import { Badge } from '@/components/ui/badge';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { WEB_ANALYTICS_NAV, type WebAnalyticsNavGroup, type WebAnalyticsNavLeaf } from './webAnalyticsNavTree';

function SubNavLeafLink({ leaf, active }: { leaf: WebAnalyticsNavLeaf; active: boolean }) {
  const { t } = useTranslation();
  const wsPath = useWorkspacePath();
  return (
    <Link
      to={wsPath(`/analytics/${leaf.key}`)}
      data-section-nav-item
      data-active={active}
      className={cn(
        'flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-sm transition-colors',
        active ? 'bg-primary/10 font-medium text-primary' : 'text-muted-foreground hover:bg-muted hover:text-foreground',
      )}
    >
      <span className="truncate">{t(leaf.labelKey as TranslationKey)}</span>
      {!leaf.built && <Badge variant="outline" className="shrink-0 text-[9px] font-normal text-muted-foreground">{t('seo.nav.soon')}</Badge>}
    </Link>
  );
}

function SubNavGroup({ group, activeSubsectionKey }: { group: WebAnalyticsNavGroup; activeSubsectionKey: string | undefined }) {
  const { t } = useTranslation();
  const hasActiveChild = group.children.some((c) => c.key === activeSubsectionKey);
  // Desktop expectation: every report group is expanded on arrival, so the
  // full report tree is visible without extra clicks. Art's list is a
  // floating panel (a row of pills on a phone) that must fit the screen:
  // only the open report's group is expanded, the others open on a click.
  const isArt = isArtFamilyTheme(usePanelTheme().theme);
  const [open, setOpen] = useState(isArt ? hasActiveChild : true);

  useEffect(() => {
    if (hasActiveChild) setOpen(true);
    else if (isArt) setOpen(false);
  }, [hasActiveChild, isArt]);

  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger data-section-nav-group className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground">
        <span className="truncate font-medium">{t(group.labelKey as TranslationKey)}</span>
        <ChevronDown className={cn('h-3.5 w-3.5 shrink-0 transition-transform', open && 'rotate-180')} />
      </CollapsibleTrigger>
      <CollapsibleContent data-section-nav-sublist className="ms-2 space-y-0.5 border-s border-border/60 ps-2 pt-0.5">
        {group.children.map((child) => (
          <SubNavLeafLink key={child.key} leaf={child} active={child.key === activeSubsectionKey} />
        ))}
      </CollapsibleContent>
    </Collapsible>
  );
}

export function WebAnalyticsSectionNav({ activeSubsectionKey }: { activeSubsectionKey: string | undefined }) {
  return (
    <div data-section-nav="analytics" className="flex max-h-[30vh] w-full shrink-0 flex-col gap-0.5 overflow-y-auto border-b border-border/60 bg-card p-3 md:h-full md:max-h-none md:w-60 md:border-b-0 md:border-e">


      {WEB_ANALYTICS_NAV.map((item) => (
        item.type === 'leaf'
          ? <SubNavLeafLink key={item.key} leaf={item} active={item.key === activeSubsectionKey} />
          : <SubNavGroup key={item.key} group={item} activeSubsectionKey={activeSubsectionKey} />
      ))}
    </div>
  );
}

