/**
 * The options of one chat widget template (shared/chatTemplateCatalog.ts),
 * as edited by the Super Admin (the catalog's option defaults) and by a
 * workspace owner (their own widget): Template 1's bottom menu style and
 * labels and its pre-chat form, quick topics (and Template 1's on its home
 * screen), Template 2's example questions,
 * the rating after a chat, the transcript by email (Templates 1 and 2; hidden
 * while visitor email is switched off, shared/visitorEmail.ts), the place in
 * the queue, and the International templates' logo direction.
 * Only the keys the template reads are shown.
 *
 * `value` holds what this level sets; a key it leaves out reads `inherited`
 * (the level above). With `allowReset` a key this level sets can be handed
 * back to the level above ("Use the default"). The server cleans what is
 * saved (rows left empty are dropped), so a row being typed stays in the draft.
 */
import type { ReactElement, ReactNode } from 'react';
import { Box, CreditCard, Gift, HelpCircle, MessageCircle, Plus, Ruler, Tag, Clock, Trash2, Truck, Undo2, type LucideIcon } from 'lucide-react';
import { useTranslation, type TranslationKey } from '@/i18n';
import { toPersianDigits } from '@/lib/persian-digits';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import {
  CHAT_TEMPLATE_LIMITS,
  CHAT_TEMPLATE_LOGO_DIRECTIONS,
  CHAT_TEMPLATE_NAV_MODES,
  CHAT_TEMPLATE_NAV_STYLES,
  CHAT_TEMPLATE_PRECHAT_MODES,
  CHAT_TEMPLATE_TOPIC_ACTIONS,
  CHAT_TEMPLATE_TOPIC_CONTACT,
  CHAT_TEMPLATE_TOPIC_ICONS,
  chatTemplateOptionKeys,
  topicAction,
  withTopicAction,
  type ChatTemplateLogoDirection,
  type ChatTemplateOptionKey,
  type ChatTemplateOptions,
  type ChatTemplateTopic,
  type ChatTemplateTopicAction,
  type ChatTemplateTopicIcon,
} from '../../../../shared/chatTemplateCatalog';
import { publicHttpsUrl } from '../../../../shared/publicLink';
import { templateHadTopics, type TemplateOptionsPlan } from '../../../../shared/visitorWidgetPlanKeys';
import { VISITOR_EMAIL_FEATURES_ENABLED } from '../../../../shared/visitorEmail';
import { FlowSelect } from '@/features/widgetFlows/FlowSelect';
import { firstFlow, flowsOffered, type FlowOffer } from '@/features/widgetFlows/flowOffer';
import { flowWord } from '@/features/widgetFlows/words';
import { topicUrlWrong } from './topicDraft';

const TOPIC_ICONS: Record<ChatTemplateTopicIcon, LucideIcon> = {
  truck: Truck,
  return: Undo2,
  ruler: Ruler,
  card: CreditCard,
  box: Box,
  chat: MessageCircle,
  help: HelpCircle,
  gift: Gift,
  clock: Clock,
  tag: Tag,
};

/**
 * The brand kit's chat button glyph of each logo direction, on its Ink
 * ground (what the visitor's chat button shows): two message pills, or a
 * bubble and a dot.
 */
const LOGO_GLYPHS: Record<ChatTemplateLogoDirection, ReactElement> = {
  thread: (
    <svg viewBox="0 0 104 92" className="h-3.5 w-3.5" aria-hidden>
      <path fill="#fff" d="M21 0H41A21 21 0 0 1 62 21V21A21 21 0 0 1 41 42H4A4 4 0 0 1 0 38V21A21 21 0 0 1 21 0Z" />
      <path fill="#FF5A3C" d="M43 50H83A21 21 0 0 1 104 71V88A4 4 0 0 1 100 92H43A21 21 0 0 1 22 71V71A21 21 0 0 1 43 50Z" />
    </svg>
  ),
  open: (
    <svg viewBox="0 0 108 108" className="h-3.5 w-3.5" aria-hidden>
      <path fill="#fff" d="M41 0A41 41 0 0 1 82 41L82 78Q82 82 78 82L41 82A41 41 0 0 1 0 41A41 41 0 0 1 41 0Z" />
      <circle fill="#FF5A3C" cx="96" cy="96" r="12" />
    </svg>
  ),
};

/** Where "book a time" goes in one workspace (shared/widgetBooking.ts). */
export interface TopicBooking {
  /** The page it opens for this workspace's visitors; null: it starts a conversation. */
  url: string | null;
  /** The departments visitors may choose for a chat. */
  departments: ReadonlyArray<{ id: string; name: string }>;
}

/** The department select's value for none (Radix takes no empty one). */
const NO_DEPARTMENT = 'none';
const hostOf = (url: string) => new URL(url).host;

/** The Super Admin's defaults are for every plan. */
const EVERY_PLAN: TemplateOptionsPlan = { quickTopics: true, booking: true, queuePlace: true, flows: true };

export interface TemplateOptionsFieldsProps {
  templateId: string;
  /**
   * What the workspace's plan gives of the options with a key of their own
   * (default: all). One it does not give shows only while it is stored, and
   * can then be turned off or removed, never on.
   */
  plan?: TemplateOptionsPlan;
  /** What this level sets. */
  value: ChatTemplateOptions;
  /** What a key this level leaves out reads (the level above). */
  inherited?: ChatTemplateOptions;
  onChange: (next: ChatTemplateOptions) => void;
  disabled?: boolean;
  /** Offer handing a key back to the level above. */
  allowReset?: boolean;
  /** Prefix of the form controls' ids (two editors may be on one page). */
  idPrefix: string;
  /** The visitors' language, for a label nobody wrote (default: the dashboard's). */
  visitorLocale?: string;
  /**
   * "Book a time" as something a topic does: this workspace's booking, or
   * 'each' for the Super Admin's defaults, where every workspace has its own.
   * Without it (a backend from before it) it is offered for no other topic.
   */
  booking?: TopicBooking | 'each' | null;
  /** The booking link's own field, shown once under the topics while one of them books a time. */
  bookingField?: ReactNode;
  /** The workspace's guided flows a topic can start; none in the Super Admin's defaults, which know no workspace's. */
  flows?: FlowOffer;
  /** A workspace's links to the translations of its topics and examples, shown once there are any. */
  translations?: { topics: ReactNode; askExamples: ReactNode };
}

export function TemplateOptionsFields({
  templateId, plan = EVERY_PLAN, value, inherited = {}, onChange, disabled, allowReset, idPrefix, visitorLocale, booking, bookingField, flows, translations,
}: TemplateOptionsFieldsProps) {
  const { t, locale } = useTranslation();
  const tk = (key: string, params?: Record<string, string | number>) => t(key as TranslationKey, params);
  // A row number in a placeholder or a label: attributes are not converted
  // by the Persian digits layer, so it is written in the dashboard's digits here.
  const num = (n: number) => (locale === 'fa' ? toPersianDigits(String(n)) : n);
  const keys = chatTemplateOptionKeys(templateId);
  if (!keys.length) return null;

  const read = <K extends ChatTemplateOptionKey>(key: K): ChatTemplateOptions[K] =>
    (Object.prototype.hasOwnProperty.call(value, key) ? value[key] : inherited[key]);
  const set = <K extends ChatTemplateOptionKey>(key: K, next: ChatTemplateOptions[K]) => onChange({ ...value, [key]: next });
  const reset = (key: ChatTemplateOptionKey) => {
    const next = { ...value };
    delete next[key];
    onChange(next);
  };
  const resetButton = (key: ChatTemplateOptionKey) =>
    allowReset && Object.prototype.hasOwnProperty.call(value, key) ? (
      <Button type="button" variant="link" size="sm" className="h-auto p-0 text-[11px]" disabled={disabled} onClick={() => reset(key)}>
        {t('widgetCatalog.workspace.useDefault')}
      </Button>
    ) : null;

  const topics = (read('topics') ?? []) as ChatTemplateTopic[];
  const setTopic = (index: number, patch: Partial<ChatTemplateTopic>) =>
    set('topics', topics.map((topic, i) => (i === index ? { ...topic, ...patch } : topic)));
  const setTopicAction = (index: number, action: ChatTemplateTopicAction) =>
    set('topics', topics.map((topic, i) => (i === index ? {
      ...withTopicAction(topic, action),
      // Starts with one of them: a save keeps no topic that names none.
      ...(action === 'flow' ? { flowId: topic.flowId || firstFlow(flows) } : {}),
    } : topic)));
  // Topics on Template 1's home are each workspace's own choice (owner,
  // 2026-12-25): a default here would change widgets that never asked for it.
  const platformDefaults = booking === 'each';
  // Without the plan's topics: the ones stored in a template that had none are
  // read-only; the plain ones of the others stay as they always were.
  const topicsLocked = !plan.quickTopics && !templateHadTopics(templateId);
  const ownTopics = (value.topics ?? []).length > 0;
  /** The plan does not give what this topic does: it may become plain, or go. */
  const actionWithheld = (action: ChatTemplateTopicAction) => action !== 'message' && (!plan.quickTopics || (action === 'booking' && !plan.booking) || (action === 'flow' && !plan.flows));
  const planHint = <p className="text-[11px] text-primary" data-option-plan-locked>{t('plan.locked.upgradeHint')}</p>;
  const books = plan.quickTopics && plan.booking && topics.some((topic) => topicAction(topic) === 'booking');
  const bookingNote = (topic: ChatTemplateTopic, label: string): string => {
    if (platformDefaults) return t('widgetCatalog.options.topicBookingCatalog', { label });
    if (booking?.url) return t('widgetCatalog.options.topicBookingOpens', { host: hostOf(booking.url) });
    const department = booking?.departments.find((d) => d.id === topic.departmentId)?.name;
    return department
      ? t('widgetCatalog.options.topicBookingDepartment', { label, department })
      : t('widgetCatalog.options.topicBookingNone', { label });
  };
  const visitorBase = String(visitorLocale || locale).toLowerCase().split('-')[0];
  const contactLabel = (CHAT_TEMPLATE_TOPIC_CONTACT as Record<string, string | undefined>)[visitorBase] ?? CHAT_TEMPLATE_TOPIC_CONTACT.en;
  const examples = (read('askExamples') ?? []) as string[];
  // Only the floating dock (vb) draws the label modes; the other bars keep
  // their own labels (the design's brief §7a), so there a mode other than
  // "No menu" changes nothing and is shown as what the widget draws.
  const dock = (read('navStyle') ?? CHAT_TEMPLATE_NAV_STYLES[0]) === 'vb';
  const savedMode = read('navMode') ?? CHAT_TEMPLATE_NAV_MODES[0];
  const navMode = dock || savedMode === 'none' ? savedMode : CHAT_TEMPLATE_NAV_MODES[0];

  // An on/off option: label and hint, the switch, the reset. The place in the
  // queue and the topics on the home are off until turned on, the others on
  // until turned off. `blocked` says why one cannot be turned on yet.
  const toggle = (key: 'csat' | 'transcriptEmail' | 'queuePlace' | 'homeTopics', id: string, blocked?: string, withheld = false) => {
    const on = key === 'queuePlace' || key === 'homeTopics' ? read(key) === true : read(key) !== false;
    return (
    <div className="flex items-start justify-between gap-3" data-tpl-toggle={key}>
      <div className="space-y-1">
        <Label htmlFor={`${idPrefix}-${id}`} className="text-xs font-medium">{tk(`widgetCatalog.options.${key}`)}</Label>
        <p className="text-[11px] text-muted-foreground">{blocked && !on ? blocked : tk(`widgetCatalog.options.${key}Hint`)}</p>
        {withheld && planHint}
        {resetButton(key)}
      </div>
      <Switch id={`${idPrefix}-${id}`} checked={on} disabled={disabled || (!!blocked && !on)} onCheckedChange={(next) => set(key, next)} />
    </div>
    );
  };

  const logoDirection = read('logoDirection') ?? CHAT_TEMPLATE_LOGO_DIRECTIONS[0];

  return (
    <div className="space-y-4" data-tpl-options={templateId}>
      {keys.includes('logoDirection') && (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <Label id={`${idPrefix}-logo-direction`} className="text-xs font-medium">{t('widgetCatalog.options.logoDirection')}</Label>
            {resetButton('logoDirection')}
          </div>
          <div role="radiogroup" aria-labelledby={`${idPrefix}-logo-direction`} className="grid grid-cols-2 gap-2" data-logo-direction={logoDirection}>
            {CHAT_TEMPLATE_LOGO_DIRECTIONS.map((direction) => (
              <button
                key={direction}
                type="button"
                role="radio"
                aria-checked={logoDirection === direction}
                disabled={disabled}
                data-logo-direction-option={direction}
                onClick={() => set('logoDirection', direction)}
                className={cn(
                  'flex items-center gap-2 rounded-lg border p-2 text-start text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-60',
                  logoDirection === direction ? 'border-primary bg-primary/5 ring-1 ring-primary' : 'border-border hover:bg-muted/60',
                )}
              >
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#16142B]">{LOGO_GLYPHS[direction]}</span>
                <span className="min-w-0">{tk(`widgetCatalog.options.logoDirections.${direction}`)}</span>
              </button>
            ))}
          </div>
          <p className="text-[11px] text-muted-foreground">{t('widgetCatalog.options.logoDirectionHint')}</p>
        </div>
      )}

      {keys.includes('navStyle') && (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <Label htmlFor={`${idPrefix}-nav-style`} className="text-xs font-medium">{t('widgetCatalog.options.navStyle')}</Label>
            {resetButton('navStyle')}
          </div>
          <Select value={read('navStyle') ?? CHAT_TEMPLATE_NAV_STYLES[0]} disabled={disabled} onValueChange={(v) => set('navStyle', v as ChatTemplateOptions['navStyle'])}>
            <SelectTrigger id={`${idPrefix}-nav-style`}><SelectValue /></SelectTrigger>
            <SelectContent>
              {CHAT_TEMPLATE_NAV_STYLES.map((style) => (
                <SelectItem key={style} value={style}>{tk(`widgetCatalog.options.navStyles.${style}`)}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}

      {keys.includes('navMode') && (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <Label htmlFor={`${idPrefix}-nav-mode`} className="text-xs font-medium">{t('widgetCatalog.options.navMode')}</Label>
            {resetButton('navMode')}
          </div>
          <Select value={navMode} disabled={disabled} onValueChange={(v) => set('navMode', v as ChatTemplateOptions['navMode'])}>
            <SelectTrigger id={`${idPrefix}-nav-mode`}><SelectValue /></SelectTrigger>
            <SelectContent>
              {CHAT_TEMPLATE_NAV_MODES.filter((mode) => dock || mode === 'active' || mode === 'none').map((mode) => (
                <SelectItem key={mode} value={mode}>
                  {dock || mode !== 'active' ? tk(`widgetCatalog.options.navModes.${mode}`) : t('widgetCatalog.options.navModeOwn')}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {!dock && <p className="text-[11px] text-muted-foreground" data-nav-mode-hint>{t('widgetCatalog.options.navModeDockOnly')}</p>}
        </div>
      )}

      {platformDefaults && keys.some((key) => key === 'topics' || key === 'queuePlace') && (
        <p className="text-[11px] leading-relaxed text-muted-foreground" data-option-plan-note>{t('widgetCatalog.options.planNote')}</p>
      )}

      {keys.includes('topics') && (!topicsLocked || ownTopics) && (
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <Label className="text-xs font-medium">{t('widgetCatalog.options.topics')}</Label>
            {resetButton('topics')}
          </div>
          <p className="text-[11px] text-muted-foreground">{t('widgetCatalog.options.topicsHint', { max: CHAT_TEMPLATE_LIMITS.topics })}</p>
          {topicsLocked && planHint}
          {topics.map((topic, index) => {
            const n = num(index + 1);
            const action = topicAction(topic);
            const withheld = actionWithheld(action);
            const rowDisabled = disabled || topicsLocked || withheld;
            const labelWithout = topic.fallback?.trim() || contactLabel;
            const departments = action === 'booking' && booking && booking !== 'each' && !booking.url ? booking.departments : [];
            return (
              <div key={index} className="space-y-2" data-topic-row={index}>
                <div className="flex flex-wrap items-center gap-2">
                  <Select value={topic.icon} disabled={rowDisabled} onValueChange={(icon) => setTopic(index, { icon: icon as ChatTemplateTopicIcon })}>
                    <SelectTrigger className="w-[132px] shrink-0" aria-label={t('widgetCatalog.options.topicIcon', { n })}><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {CHAT_TEMPLATE_TOPIC_ICONS.map((icon) => {
                        const Icon = TOPIC_ICONS[icon];
                        return (
                          <SelectItem key={icon} value={icon}>
                            <span className="flex items-center gap-2"><Icon className="h-3.5 w-3.5" />{tk(`widgetCatalog.options.icons.${icon}`)}</span>
                          </SelectItem>
                        );
                      })}
                    </SelectContent>
                  </Select>
                  {/* On a phone the label takes the next line, with its remove button. */}
                  <div className="flex min-w-[184px] flex-1 items-center gap-2">
                    <Input
                      value={topic.label}
                      maxLength={CHAT_TEMPLATE_LIMITS.topicLabel}
                      dir="auto"
                      disabled={rowDisabled}
                      aria-label={t('widgetCatalog.options.topicLabel', { n })}
                      placeholder={t('widgetCatalog.options.topicLabel', { n })}
                      onChange={(e) => setTopic(index, { label: e.target.value })}
                    />
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="h-9 w-9 shrink-0"
                      disabled={disabled}
                      aria-label={t('widgetCatalog.options.removeTopic', { n })}
                      onClick={() => set('topics', topics.filter((_, i) => i !== index))}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                </div>
                {(plan.quickTopics || withheld) && <div className="flex flex-wrap items-start gap-2 border-s-2 border-border/70 ps-3">
                  <Select value={action} disabled={disabled || topicsLocked} onValueChange={(next) => setTopicAction(index, next as ChatTemplateTopicAction)}>
                    <SelectTrigger className="h-9 w-[200px] shrink-0 text-xs" aria-label={t('widgetCatalog.options.topicAction', { n })}><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {CHAT_TEMPLATE_TOPIC_ACTIONS.filter((one) => action === one || (!actionWithheld(one) && (one !== 'booking' || booking) && (one !== 'flow' || flowsOffered(flows)))).map((one) => (
                        <SelectItem key={one} value={one}>{tk(`widgetCatalog.options.topicActions.${one}`)}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {action === 'link' && (
                    <div className="min-w-[180px] flex-1 space-y-1">
                      <Input
                        type="url"
                        inputMode="url"
                        dir="ltr"
                        className="h-9 text-start text-xs"
                        value={topic.url ?? ''}
                        disabled={rowDisabled}
                        aria-label={t('widgetCatalog.options.topicUrl', { n })}
                        aria-invalid={topicUrlWrong(topic) || undefined}
                        aria-describedby={topicUrlWrong(topic) ? `${idPrefix}-topic-${index}-url` : undefined}
                        placeholder={t('widgetCatalog.options.topicUrlPlaceholder')}
                        onChange={(e) => setTopic(index, { url: e.target.value })}
                      />
                      {topicUrlWrong(topic) && (
                        <p id={`${idPrefix}-topic-${index}-url`} className="text-[11px] text-destructive">{t('widgetCatalog.options.topicUrlInvalid')}</p>
                      )}
                    </div>
                  )}
                  {action === 'flow' && flows && (
                    <FlowSelect
                      className="min-w-[180px] flex-1" offer={flows} value={topic.flowId ?? ''} disabled={rowDisabled}
                      notLive={flowWord(t, locale, 'select.notLiveTopic', { label: labelWithout })} onPick={(flowId) => setTopic(index, { flowId })}
                    />
                  )}
                  {topic.kind && (
                    <Input
                      className="h-9 min-w-[180px] flex-1 text-xs"
                      value={topic.fallback ?? ''}
                      maxLength={CHAT_TEMPLATE_LIMITS.topicLabel}
                      dir="auto"
                      disabled={rowDisabled}
                      aria-label={t('widgetCatalog.options.topicFallback', { n })}
                      placeholder={t('widgetCatalog.options.topicFallbackPlaceholder', { label: contactLabel })}
                      onChange={(e) => setTopic(index, { fallback: e.target.value })}
                    />
                  )}
                  {departments.length > 0 && (
                    <Select
                      value={departments.some((d) => d.id === topic.departmentId) ? topic.departmentId : NO_DEPARTMENT}
                      disabled={rowDisabled}
                      onValueChange={(id) => setTopic(index, { departmentId: id === NO_DEPARTMENT ? undefined : id })}
                    >
                      <SelectTrigger className="h-9 min-w-[180px] flex-1 text-xs" aria-label={t('widgetCatalog.options.topicDepartment', { n })}><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value={NO_DEPARTMENT}>{t('widgetCatalog.options.topicDepartmentNone')}</SelectItem>
                        {departments.map((d) => <SelectItem key={d.id} value={d.id}>{d.name}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  )}
                  {withheld && !topicsLocked && planHint}
                  {!withheld && (action === 'ai' || action === 'booking' || (action === 'link' && !publicHttpsUrl(topic.url))) && (
                    <p className="basis-full break-words text-[11px] leading-relaxed text-muted-foreground" data-topic-note>
                      {action === 'booking' ? bookingNote(topic, labelWithout)
                        : t(action === 'ai' ? 'widgetCatalog.options.topicAiNote' : 'widgetCatalog.options.topicLinkNote', { label: labelWithout })}
                    </p>
                  )}
                </div>}
              </div>
            );
          })}
          {!topicsLocked && topics.length < CHAT_TEMPLATE_LIMITS.topics && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={disabled}
              onClick={() => set('topics', [...topics, { label: '', icon: CHAT_TEMPLATE_TOPIC_ICONS[topics.length % CHAT_TEMPLATE_TOPIC_ICONS.length] }])}
            >
              <Plus className="me-1 h-3.5 w-3.5" />{t('widgetCatalog.options.addTopic')}
            </Button>
          )}
          {books && bookingField}
          {topics.length > 0 && translations?.topics}
        </div>
      )}

      {keys.includes('homeTopics') && !platformDefaults && (plan.quickTopics || value.homeTopics === true)
        && toggle('homeTopics', 'home-topics', topics.length ? undefined : t('widgetCatalog.options.homeTopicsNone'), !plan.quickTopics)}

      {keys.includes('askExamples') && (
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <Label className="text-xs font-medium">{t('widgetCatalog.options.askExamples')}</Label>
            {resetButton('askExamples')}
          </div>
          <p className="text-[11px] text-muted-foreground">{t('widgetCatalog.options.askExamplesHint', { max: CHAT_TEMPLATE_LIMITS.askExamples })}</p>
          {Array.from({ length: CHAT_TEMPLATE_LIMITS.askExamples }, (_, index) => (
            <Input
              key={index}
              value={examples[index] ?? ''}
              maxLength={CHAT_TEMPLATE_LIMITS.askExample}
              dir="auto"
              disabled={disabled}
              aria-label={t('widgetCatalog.options.askExample', { n: num(index + 1) })}
              placeholder={t('widgetCatalog.options.askExample', { n: num(index + 1) })}
              onChange={(e) => {
                const next = Array.from({ length: CHAT_TEMPLATE_LIMITS.askExamples }, (_, i) => (i === index ? e.target.value : examples[i] ?? ''));
                while (next.length && !next[next.length - 1]) next.pop();
                set('askExamples', next);
              }}
            />
          ))}
          {examples.some(Boolean) && translations?.askExamples}
        </div>
      )}

      {keys.includes('prechatMode') && (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <Label htmlFor={`${idPrefix}-prechat-mode`} className="text-xs font-medium">{t('widgetCatalog.options.prechatMode')}</Label>
            {resetButton('prechatMode')}
          </div>
          <Select value={read('prechatMode') ?? CHAT_TEMPLATE_PRECHAT_MODES[0]} disabled={disabled} onValueChange={(v) => set('prechatMode', v as ChatTemplateOptions['prechatMode'])}>
            <SelectTrigger id={`${idPrefix}-prechat-mode`}><SelectValue /></SelectTrigger>
            <SelectContent>
              {CHAT_TEMPLATE_PRECHAT_MODES.map((mode) => (
                <SelectItem key={mode} value={mode}>{tk(`widgetCatalog.options.prechatModes.${mode}`)}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-[11px] text-muted-foreground">{t('widgetCatalog.options.prechatModeHint')}</p>
        </div>
      )}

      {keys.includes('csat') && toggle('csat', 'csat')}
      {keys.includes('queuePlace') && (plan.queuePlace || value.queuePlace === true) && toggle('queuePlace', 'queue-place', undefined, !plan.queuePlace)}
      {/* No email to visitors while the platform's switch is off (shared/visitorEmail.ts). */}
      {keys.includes('transcriptEmail') && VISITOR_EMAIL_FEATURES_ENABLED && toggle('transcriptEmail', 'transcript-email')}
    </div>
  );
}
