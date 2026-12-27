/**
 * Widget → Chat tools (docs/visitor-widget/P6.md §10): what visitors can do
 * with their chat, a switch each, the menu they get with what is on, and how
 * a rating looks. Every change goes through the page's save layer. What the
 * plan lacks is named once with the way to the plans; what is stored of it
 * stays here and can be turned off.
 */
import { useId, type HTMLAttributes } from 'react';
import { Ellipsis, ExternalLink, Info, Mail, MessageSquareX, Printer, SlidersHorizontal, Star, type LucideIcon } from 'lucide-react';
import { useTranslation } from '@/i18n';
import { LockedWidgetFeatures } from '@/components/app/widget/LockedWidgetFeatures';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { useKeysOnSale } from '@/hooks/useKeysOnSale';
import { capabilityLabel } from '@/lib/capability-i18n';
import { cn } from '@/lib/utils';
import { CONTROLS_PLAN_KEYS, PANEL_CONTROL_PARTS } from '@/lib/widgetTabs';
import type { WidgetSettings } from '@/types/models';
import type { ChatTemplateOptions } from '../../../shared/chatTemplateCatalog';
import { VISITOR_EMAIL_FEATURES_ENABLED } from '../../../shared/visitorEmail';
import { WIDGET_TICKETS_KEY, type VisitorWidgetPlanKey } from '../../../shared/visitorWidgetPlanKeys';
import { CALL_SWITCHES } from '../../../shared/callScreenShare';
import { CONTROL_SWITCHES, controlParts, RATING_STYLE_SWITCH, RATING_STYLES, templateRatingLook, type ControlPart } from '../../../shared/widgetControls';
import { chatWidgetTemplate } from '../../../shared/widgetTemplates';
import { menuItems } from './menuItems';
import { MenuPreview } from './MenuPreview';
import { RatingLooks } from './RatingLooks';

const ICONS: Record<ControlPart, LucideIcon> = {
  menu: Ellipsis, window: ExternalLink, end: MessageSquareX, export: Printer, transcript: Mail, reminder: Star,
};

/** One line in the place of the settings, or over them. */
function Line({ children, className, ...rest }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div className={cn('flex items-start gap-2 rounded-lg border border-border bg-card p-4 text-sm text-muted-foreground', className)} {...rest}>
      <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
      <p className="min-w-0">{children}</p>
    </div>
  );
}

export function ChatControlsSection({ settings, gives, includes, template, languages, onChange }: {
  /** What the page shows: the server's, with what was just changed over it. */
  settings: Partial<WidgetSettings>;
  /** Whether the plan has this key. */
  gives: (key: VisitorWidgetPlanKey) => boolean;
  /** Another module or feature of the plan. */
  includes: (key: string) => boolean;
  /** The template visitors wear now. */
  template: { id: string; options: ChatTemplateOptions };
  /** Visitors have languages to choose from. */
  languages: boolean;
  /** Shown at once and saved; a refusal is told, and takes the change back. */
  onChange: (patch: Partial<WidgetSettings>) => void;
}) {
  const { t, dir, locale } = useTranslation();
  const id = useId();
  const onSale = useKeysOnSale(CONTROLS_PLAN_KEYS);

  // Before migration 453 the page works as before; this part says it is on its way.
  if (typeof settings[CONTROL_SWITCHES.menu.column] !== 'boolean') return <Line dir={dir} data-controls-updating>{t('chatControls.updating')}</Line>;

  const planned = (part: ControlPart) => gives(CONTROL_SWITCHES[part].planKey);
  const stored = (part: ControlPart) => settings[CONTROL_SWITCHES[part].column] === true;
  const shown = PANEL_CONTROL_PARTS.filter((part) => planned(part) || stored(part));
  const lookPlanned = gives(RATING_STYLE_SWITCH.planKey);
  const look = RATING_STYLES.find((one) => one === settings.rating_style) ?? 'auto';
  const lookShown = lookPlanned || look !== 'auto';
  const lacking = CONTROLS_PLAN_KEYS.filter((key) => !gives(key));
  if (!shown.length && !lookShown && !lacking.some((key) => onSale.includes(key))) return <Line dir={dir} data-controls-none>{t('chatControls.none')}</Line>;

  const chatOn = settings.chat_enabled !== false && includes('chat');
  // t1 and t2 draw a menu of their own.
  const own = chatWidgetTemplate(template.id)?.coreFeatures === true;
  const on = controlParts(Object.fromEntries(CONTROLS_PLAN_KEYS.map((key) => [key, gives(key)])), settings, VISITOR_EMAIL_FEATURES_ENABLED);
  // What other tabs of the page turn on stands in the same menu.
  const ticketsOn = gives(WIDGET_TICKETS_KEY) && (settings.ticket_mode ?? 'off') !== 'off';
  const callsOn = gives(CALL_SWITCHES.actions.planKey) && settings[CALL_SWITCHES.actions.column] === true;
  const transcriptOffered = template.options.transcriptEmail !== false;
  const optionOff = (option: 'csat' | 'transcriptEmail') => t('chatControls.optionOff', { option: t(`widgetCatalog.options.${option}`) });

  const hint = (part: ControlPart): string => {
    if (part !== 'menu') return t(`chatControls.parts.${part}Hint`);
    if (own) return t('chatControls.parts.menuOwn');
    return [t('chatControls.parts.menuHint'), ...(languages ? [t('chatControls.parts.menuLanguage')] : [])].join(' ');
  };
  const note = (part: ControlPart): string | null => {
    if (!planned(part)) return t('chatControls.lockedKept');
    if (part === 'menu' && own && !languages) return t('chatControls.parts.menuOneLanguage');
    if (part === 'transcript' && !transcriptOffered) return optionOff('transcriptEmail');
    if (part === 'reminder' && !includes('ai_assistant')) return t('chatControls.needs', { feature: capabilityLabel('ai_assistant', locale) });
    return null;
  };
  const lookNote = !lookPlanned ? t('chatControls.rating.lockedKept') : template.options.csat === false ? optionOff('csat') : null;

  return (
    <div dir={dir} className="space-y-4" data-chat-controls>
      <LockedWidgetFeatures keys={lacking} />
      {!chatOn && <Line data-controls-chat-off>{t('chatControls.chatOff')}</Line>}
      {shown.length > 0 && (
        <Card className="card-elevated">
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-base"><SlidersHorizontal className="h-4 w-4 shrink-0 text-primary" aria-hidden />{t('chatControls.title')}</CardTitle>
            <CardDescription>{t('chatControls.description')}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="divide-y divide-border">
              {shown.map((part) => {
                const Icon = ICONS[part];
                const said = note(part);
                return (
                  <div key={part} data-control-part={part} className="flex items-start justify-between gap-4 py-3 first:pt-0 last:pb-0">
                    <div className="flex min-w-0 items-start gap-3">
                      <div className="shrink-0 rounded-lg bg-primary/10 p-2"><Icon className="h-4 w-4 text-primary" aria-hidden /></div>
                      <div className="min-w-0 space-y-0.5">
                        <Label htmlFor={`${id}-${part}`} className="text-sm">{t(`chatControls.parts.${part}`)}</Label>
                        <div id={`${id}-${part}-says`} className="space-y-0.5 text-xs leading-relaxed text-muted-foreground">
                          <p>{hint(part)}</p>
                          {said && <p data-control-note className="font-medium text-foreground">{said}</p>}
                        </div>
                      </div>
                    </div>
                    <Switch
                      id={`${id}-${part}`} checked={stored(part)} aria-describedby={`${id}-${part}-says`}
                      onCheckedChange={(next) => onChange({ [CONTROL_SWITCHES[part].column]: next })}
                    />
                  </div>
                );
              })}
            </div>
            {chatOn && <div className="border-t border-border pt-4"><MenuPreview items={menuItems(on, { own, languages, tickets: ticketsOn, calls: callsOn, transcript: transcriptOffered })} /></div>}
          </CardContent>
        </Card>
      )}
      {lookShown && (
        <Card className="card-elevated" data-controls-rating>
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-base"><Star className="h-4 w-4 shrink-0 text-primary" aria-hidden />{t('chatControls.rating.title')}</CardTitle>
            <CardDescription>{t('chatControls.rating.description')}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2">
            <p id={`${id}-look`} className="text-xs font-medium">{t('chatControls.rating.label')}</p>
            <RatingLooks
              labelledBy={`${id}-look`} describedBy={lookNote ? `${id}-look-says` : undefined} value={look} own={templateRatingLook(template.id)} planned={lookPlanned}
              onChange={(next) => onChange({ [RATING_STYLE_SWITCH.column]: next })}
            />
            {lookNote && <p id={`${id}-look-says`} data-control-note className="text-xs font-medium leading-relaxed text-foreground">{lookNote}</p>}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
