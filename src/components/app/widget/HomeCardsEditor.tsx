/**
 * Widget → Appearance → Home screen cards (shared/widgetHomeCards.ts): add,
 * order (buttons, or a drag of the handle), fill in, preview and remove the
 * cards at the end of the widget's home screen.
 *
 * Every edit goes to the page's draft at once (the live preview follows) and
 * is saved as the page saves everything, but only while the whole list is
 * valid: a card still being filled in keeps the list out of the save, and the
 * editor says so (WidgetPage decides, with homeCardsProblem). A picture is
 * uploaded to the platform's storage and kept as its key, or is an https
 * address. A plan without the feature shows the stored cards read only, with
 * their removal.
 */
import { useId, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { defaultFilter } from 'cmdk';
import {
  AlertCircle, ArrowDown, ArrowUp, BookOpen, Check, ChevronsUpDown, GripVertical, Image as ImageIcon, LayoutList, Loader2, MessageCircle, Plus, Trash2, Upload, Video,
  type LucideIcon,
} from 'lucide-react';
import { useTranslation, type TranslationKey } from '@/i18n';
import { toPersianDigits } from '@/lib/persian-digits';
import { foldForSearch, searchable } from '@/lib/searchText';
import { settingsErrorMessage } from '@/lib/settingsErrors';
import { cn } from '@/lib/utils';
import { toast } from '@/hooks/use-toast';
import { HOME_IMAGE_TYPES, HomeImageError, useHomeImages } from '@/hooks/useWidgetFirstImpression';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { homeCardsEn } from '@/i18n/widgetHome';
import {
  HOME_CARD_LIMITS, HOME_CARD_LOCALES, HOME_CARD_TYPES, homeCardWords, isVideoFileUrl,
  type HomeCardLocale, type HomeCardProblem, type HomeCardText, type HomeCardType, type PanelHomeCard,
} from '../../../../shared/widgetHomeCards';
import { publicHttpsUrl } from '../../../../shared/publicLink';
import { FlowSelect } from '@/features/widgetFlows/FlowSelect';
import { flowsOffered, type FlowOffer } from '@/features/widgetFlows/flowOffer';
import { homeCardsProblem, newHomeCard } from './homeCardsDraft';

/** How an address starts, in every language. */
const ADDRESS_START = 'https://';

const TYPE_ICONS: Record<HomeCardType, LucideIcon> = { article: BookOpen, image: ImageIcon, video: Video, contact: MessageCircle };

export interface HomeCardArticle {
  slug: string;
  title: string;
}

export interface HomeCardsEditorProps {
  workspaceId: string;
  /** The drafted cards, as typed. */
  cards: PanelHomeCard[];
  /** What the server holds. */
  saved: readonly PanelHomeCard[] | null | undefined;
  /** The plan includes the cards (widget_home_cards). */
  allowed: boolean;
  /** The languages visitors may have; one a card already has a text in is offered too. */
  locales: readonly string[];
  /** The published articles; undefined while they load. */
  articles: readonly HomeCardArticle[] | undefined;
  articlesFailed: boolean;
  kbEnabled: boolean;
  chatEnabled: boolean;
  /** The guided flows a contact card can start. */
  flows?: FlowOffer;
  onChange: (next: PanelHomeCard[]) => void;
  /** The link to these texts' translations, once there is a card. */
  translations?: ReactNode;
}

type Patch = Record<string, unknown>;

export function HomeCardsEditor({
  workspaceId, cards, saved, allowed, locales, articles, articlesFailed, kbEnabled, chatEnabled, flows, onChange, translations,
}: HomeCardsEditorProps) {
  const { t, locale } = useTranslation();
  const tk = (key: string, params?: Record<string, string | number>) => t(key as TranslationKey, params);
  // Attributes are not converted by the Persian digits layer.
  const num = (n: number) => (locale === 'fa' ? toPersianDigits(String(n)) : n);
  const baseId = useId();
  const listRef = useRef<HTMLOListElement>(null);
  // What an upload that ends later adds its picture to.
  const latest = useRef({ cards, onChange });
  latest.current = { cards, onChange };

  const used = (l: HomeCardLocale) => cards.some((c) => [c.title, 'alt' in c ? c.alt : undefined, 'text' in c ? c.text : undefined].some((x) => x?.[l]));
  const languages = HOME_CARD_LOCALES.filter((l) => locales.includes(l) || used(l));
  const shownLanguages: readonly HomeCardLocale[] = languages.length ? languages : ['en'];
  const [picked, setPicked] = useState<HomeCardLocale | null>(null);
  const lang = picked && shownLanguages.includes(picked) ? picked : shownLanguages.find((l) => l === locales[0]) ?? shownLanguages[0];

  const [moved, setMoved] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [dragged, setDragged] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);

  const listProblem = homeCardsProblem(cards, workspaceId);
  /** Why a request was refused, in the dashboard's language. */
  const reason = (err: unknown) => {
    const code = err instanceof HomeImageError ? err.code : '';
    if (code === 'network') return t('widgetPage.save.errorNetwork');
    if (code !== 'uploadTitle' && code !== 'removeTitle' && Object.prototype.hasOwnProperty.call(homeCardsEn.errors, code)) return tk(`homeCards.errors.${code}`);
    return settingsErrorMessage(err, t);
  };
  const images = useHomeImages(workspaceId, {
    cards,
    saved,
    waiting: !!listProblem,
    onDeleteFailed: (err) => toast({ title: t('homeCards.errors.removeTitle'), description: reason(err) }),
  });

  const problemText = (problem: HomeCardProblem) => tk(`homeCards.problems.${problem}`, { max: num(HOME_CARD_LIMITS.cards) });
  const patchIn = (list: readonly PanelHomeCard[], id: string, patch: Patch) => list.map((c) => {
    if (c.id !== id) return c;
    const next: Patch = { ...c, ...patch };
    for (const key of Object.keys(next)) if (next[key] === undefined) delete next[key];
    return next as unknown as PanelHomeCard;
  });
  const update = (id: string, patch: Patch) => onChange(patchIn(cards, id, patch));
  const move = (from: number, to: number) => {
    if (to < 0 || to >= cards.length || from === to) return;
    const next = [...cards];
    const [card] = next.splice(from, 1);
    next.splice(to, 0, card);
    onChange(next);
    setMoved(t('homeCards.moved', { n: num(to + 1) }));
    // The button pressed goes with its card; at an end it is disabled, so the other one is focused.
    requestAnimationFrame(() => {
      const row = listRef.current?.querySelector<HTMLElement>(`[data-home-card="${card.id}"]`);
      const active = document.activeElement;
      if (row && (!active || active === document.body || (active as HTMLButtonElement).disabled)) {
        row.querySelector<HTMLButtonElement>('[data-card-move]:not(:disabled)')?.focus();
      }
    });
  };

  async function pickFile(id: string, file: File) {
    setBusy(id);
    try {
      const { key, url } = await images.upload(file);
      const now = latest.current;
      if (!now.cards.some((c) => c.id === id)) {
        // The card was removed meanwhile.
        images.giveUp(key);
        return;
      }
      images.place(key);
      now.onChange(patchIn(now.cards, id, { image_key: key, image_src: url, image_url: undefined }));
    } catch (err) {
      toast({ title: t('homeCards.errors.uploadTitle'), description: reason(err), variant: 'destructive' });
    } finally {
      setBusy(null);
    }
  }

  const dropOn = (e: DragEvent, id: string) => {
    if (!dragged) return;
    e.preventDefault();
    const from = cards.findIndex((c) => c.id === dragged);
    const to = cards.findIndex((c) => c.id === id);
    setDragged(null);
    setOver(null);
    if (from >= 0 && to >= 0) move(from, to);
  };

  /** One text, in the language chosen above. */
  const textField = (card: PanelHomeCard, field: 'title' | 'alt' | 'text', label: string, max: number, error: string | null, hint?: string) => {
    const value = ((card as unknown as Record<string, unknown>)[field] as HomeCardText | undefined) ?? {};
    const id = `${baseId}-${card.id}-${field}`;
    return (
      <div className="space-y-1">
        <Label htmlFor={id} className="text-xs font-medium">{label}</Label>
        <Input
          id={id}
          lang={lang}
          dir="auto"
          maxLength={max}
          disabled={!allowed}
          value={value[lang] ?? ''}
          placeholder={homeCardWords(value, []) || undefined}
          aria-invalid={!!error || undefined}
          aria-describedby={error ? `${id}-error` : hint ? `${id}-hint` : undefined}
          onChange={(e) => {
            const next: HomeCardText = { ...value, [lang]: e.target.value };
            if (!e.target.value) delete next[lang];
            // An optional text with nothing left is no text.
            update(card.id, { [field]: Object.keys(next).length || field === 'alt' || (field === 'title' && (card.type === 'video' || card.type === 'contact')) ? next : undefined });
          }}
        />
        {error ? <p id={`${id}-error`} className="text-[11px] text-destructive">{error}</p>
          : hint ? <p id={`${id}-hint`} className="text-[11px] text-muted-foreground">{hint}</p> : null}
      </div>
    );
  };

  const urlField = (card: PanelHomeCard, field: 'href' | 'video_url' | 'image_url', label: string, error: string | null, hint?: string) => {
    const value = ((card as unknown as Record<string, unknown>)[field] as string | undefined) ?? '';
    const id = `${baseId}-${card.id}-${field}`;
    return (
      <div className="space-y-1">
        <Label htmlFor={id} className="text-xs font-medium">{label}</Label>
        <Input
          id={id}
          type="url"
          inputMode="url"
          dir="ltr"
          className="text-start"
          disabled={!allowed}
          value={value}
          placeholder={ADDRESS_START}
          aria-invalid={!!error || undefined}
          aria-describedby={error ? `${id}-error` : hint ? `${id}-hint` : undefined}
          onChange={(e) => update(card.id, { [field]: e.target.value || (field === 'video_url' ? '' : undefined) })}
        />
        {error ? <p id={`${id}-error`} className="text-[11px] text-destructive">{error}</p>
          : hint ? <p id={`${id}-hint`} className="text-[11px] text-muted-foreground">{hint}</p> : null}
      </div>
    );
  };

  const pictureField = (card: PanelHomeCard & { type: 'image' | 'video' }, error: (field: string) => string | null) => {
    const poster = card.type === 'video';
    const src = card.image_key ? card.image_src : publicHttpsUrl(card.image_url) ?? undefined;
    const loading = busy === card.id;
    const missing = error('image_key') ?? (card.image_url ? null : error('image_url'));
    return (
      <div className="space-y-2" data-card-picture>
        <p className="text-xs font-medium">{poster ? t('homeCards.fields.poster') : t('homeCards.fields.picture')}</p>
        <div className="flex flex-wrap items-center gap-3">
          <span className="flex h-16 w-28 shrink-0 items-center justify-center overflow-hidden rounded-md border border-border bg-muted">
            {src
              ? <img src={src} alt="" referrerPolicy="no-referrer" className="h-full w-full object-cover" />
              : <ImageIcon className="h-5 w-5 text-muted-foreground" aria-hidden />}
          </span>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" size="sm" disabled={!allowed || busy !== null}
              onClick={(e) => e.currentTarget.parentElement?.querySelector<HTMLInputElement>('input[type="file"]')?.click()}>
              {loading ? <Loader2 className="me-1 h-3.5 w-3.5 animate-spin" aria-hidden /> : <Upload className="me-1 h-3.5 w-3.5" aria-hidden />}
              {loading ? t('homeCards.fields.uploading') : card.image_key ? t('homeCards.fields.replace') : t('homeCards.fields.upload')}
            </Button>
            <input
              type="file"
              hidden
              accept={HOME_IMAGE_TYPES.join(',')}
              aria-label={poster ? t('homeCards.fields.poster') : t('homeCards.fields.picture')}
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (file) void pickFile(card.id, file);
              }}
            />
            {(card.image_key || card.image_url) && (
              <Button type="button" variant="ghost" size="sm" disabled={!allowed || loading} onClick={() => update(card.id, { image_key: undefined, image_src: undefined, image_url: undefined })}>
                {t('homeCards.fields.removePicture')}
              </Button>
            )}
          </div>
        </div>
        <p className="text-[11px] text-muted-foreground">{t('homeCards.fields.pictureHint')}</p>
        {missing && <p className="text-[11px] text-destructive">{missing}</p>}
        {!card.image_key && urlField(card, 'image_url', t('homeCards.fields.pictureUrl'), card.image_url ? error('image_url') : null,
          poster ? t('homeCards.fields.posterHint') : card.image_url ? t('homeCards.fields.remotePicture') : undefined)}
      </div>
    );
  };

  const notes = (card: PanelHomeCard): string[] => {
    if (!allowed) return [];
    if (card.type === 'contact') return chatEnabled ? [] : [t('homeCards.notes.chatOff')];
    if (card.type !== 'article') return [];
    if (!kbEnabled) return [t('homeCards.notes.helpOff')];
    if (articlesFailed) return [t('homeCards.notes.articlesFailed')];
    if (!articles) return [];
    if (!articles.length) return [t('homeCards.notes.noArticles')];
    return card.slug && !articles.some((a) => a.slug === card.slug) ? [t('homeCards.notes.articleGone')] : [];
  };

  return (
    <Card className="card-elevated" data-home-cards-editor>
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-base">
          <LayoutList className="h-4 w-4 text-primary" aria-hidden /> {t('homeCards.title')}
        </CardTitle>
        <CardDescription>{t('homeCards.description', { max: num(HOME_CARD_LIMITS.cards) })}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4 p-6 pt-0">
        {!allowed && (
          <div className="space-y-1">
            <p className="text-xs">{t('homeCards.notes.locked')}</p>
            <p className="text-[11px] text-primary">{t('plan.locked.upgradeHint')}</p>
          </div>
        )}
        {allowed && listProblem && (
          <p role="status" data-cards-unsaved className="flex items-start gap-2 rounded-lg bg-warning/10 px-3 py-2 text-xs leading-relaxed text-amber-800 dark:text-amber-300">
            <AlertCircle className="mt-px h-3.5 w-3.5 shrink-0" aria-hidden />
            <span>{listProblem.index === null ? problemText(listProblem.problem) : t('homeCards.notes.unfinished')}</span>
          </p>
        )}
        {shownLanguages.length > 1 && cards.length > 0 && (
          <div className="space-y-1">
            <div role="group" aria-label={t('homeCards.languages')} className="flex w-fit gap-1 rounded-lg border border-border bg-secondary/40 p-1">
              {shownLanguages.map((l) => (
                <Button key={l} type="button" size="sm" variant={l === lang ? 'default' : 'ghost'} aria-pressed={l === lang} className="h-7 px-3 text-xs" onClick={() => setPicked(l)}>
                  {tk(`widgetCatalog.languages.${l}`)}
                </Button>
              ))}
            </div>
            <p className="text-[11px] text-muted-foreground">{t('homeCards.languageNote')}</p>
          </div>
        )}
        {!cards.length && <p className="text-xs text-muted-foreground">{t('homeCards.empty')}</p>}

        <ol ref={listRef} className="space-y-3">
          {cards.map((card, index) => {
            const n = num(index + 1);
            const Icon = TYPE_ICONS[card.type] ?? LayoutList;
            const own = homeCardsProblem([card], workspaceId);
            const problem = own ?? (listProblem && listProblem.index === index ? listProblem : null);
            const error = (field: string) => (allowed && problem?.field === field ? problemText(problem.problem) : null);
            return (
              <li
                key={card.id}
                data-home-card={card.id}
                data-home-card-type={card.type}
                className={cn('space-y-3 rounded-lg border p-3', allowed && problem ? 'border-warning' : 'border-border/70', over === card.id && dragged !== card.id && 'ring-2 ring-primary', dragged === card.id && 'opacity-50')}
                onDragOver={(e) => { if (dragged) { e.preventDefault(); setOver(card.id); } }}
                onDrop={(e) => dropOn(e, card.id)}
              >
                <div className="flex items-center gap-1">
                  {allowed && cards.length > 1 && (
                    <span
                      draggable
                      title={t('homeCards.drag', { n })}
                      data-card-handle
                      aria-hidden
                      className="cursor-grab p-1 text-muted-foreground"
                      onDragStart={(e) => {
                        e.dataTransfer.effectAllowed = 'move';
                        e.dataTransfer.setData('text/plain', card.id);
                        const row = e.currentTarget.closest('li');
                        if (row) e.dataTransfer.setDragImage?.(row, 12, 12);
                        setDragged(card.id);
                      }}
                      onDragEnd={() => { setDragged(null); setOver(null); }}
                    >
                      <GripVertical className="h-4 w-4" />
                    </span>
                  )}
                  <Icon className="mx-1 h-4 w-4 shrink-0 text-primary" aria-hidden />
                  <p className="min-w-0 flex-1 break-words text-sm font-medium">{t('homeCards.cardName', { n, type: tk(`homeCards.types.${card.type}`) })}</p>
                  {allowed && (
                    <>
                      <Button type="button" variant="ghost" size="icon" className="h-8 w-8" data-card-move="up" disabled={index === 0} aria-label={t('homeCards.moveUp', { n })} onClick={() => move(index, index - 1)}>
                        <ArrowUp className="h-4 w-4" />
                      </Button>
                      <Button type="button" variant="ghost" size="icon" className="h-8 w-8" data-card-move="down" disabled={index === cards.length - 1} aria-label={t('homeCards.moveDown', { n })} onClick={() => move(index, index + 1)}>
                        <ArrowDown className="h-4 w-4" />
                      </Button>
                    </>
                  )}
                  <Button type="button" variant="ghost" size="icon" className="h-8 w-8" aria-label={t('homeCards.remove', { n })} onClick={() => onChange(cards.filter((c) => c.id !== card.id))}>
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>

                {card.type === 'article' && (
                  <>
                    <ArticleField
                      id={`${baseId}-${card.id}-slug`}
                      slug={card.slug}
                      articles={articles}
                      disabled={!allowed}
                      error={error('slug')}
                      onPick={(slug) => update(card.id, { slug })}
                    />
                    {textField(card, 'title', t('homeCards.fields.articleTitle'), HOME_CARD_LIMITS.title, error('title'), t('homeCards.fields.articleTitleHint'))}
                  </>
                )}
                {card.type === 'image' && (
                  <>
                    {pictureField(card, error)}
                    {textField(card, 'alt', t('homeCards.fields.alt'), HOME_CARD_LIMITS.text, error('alt'), t('homeCards.fields.altHint'))}
                    {textField(card, 'title', t('homeCards.fields.titleOptional'), HOME_CARD_LIMITS.title, error('title'))}
                    {urlField(card, 'href', t('homeCards.fields.href'), error('href'), t('homeCards.fields.hrefHint'))}
                  </>
                )}
                {card.type === 'video' && (
                  <>
                    {urlField(card, 'video_url', t('homeCards.fields.video'), error('video_url'),
                      publicHttpsUrl(card.video_url) ? (isVideoFileUrl(card.video_url) ? t('homeCards.fields.videoFile') : t('homeCards.fields.videoLink')) : undefined)}
                    {textField(card, 'title', t('homeCards.fields.title'), HOME_CARD_LIMITS.title, error('title'))}
                    {pictureField(card, error)}
                  </>
                )}
                {card.type === 'contact' && (
                  <>
                    {textField(card, 'title', t('homeCards.fields.title'), HOME_CARD_LIMITS.title, error('title'))}
                    {textField(card, 'text', t('homeCards.fields.text'), HOME_CARD_LIMITS.text, error('text'))}
                    {flows && (card.flow_id || flowsOffered(flows)) && (
                      <FlowSelect offer={flows} value={card.flow_id ?? ''} optional disabled={!allowed} onPick={(id) => update(card.id, { flow_id: id || undefined })} />
                    )}
                  </>
                )}
                {notes(card).map((note) => <p key={note} data-card-note className="text-[11px] leading-relaxed text-amber-800 dark:text-amber-300">{note}</p>)}
              </li>
            );
          })}
        </ol>
        <p role="status" className="sr-only">{moved}</p>

        {allowed && cards.length < HOME_CARD_LIMITS.cards && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" variant="outline" size="sm" data-add-card><Plus className="me-1 h-3.5 w-3.5" aria-hidden />{t('homeCards.add')}</Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-72">
              {HOME_CARD_TYPES.map((type) => {
                const Icon = TYPE_ICONS[type];
                return (
                  <DropdownMenuItem key={type} data-add-card-type={type} className="items-start gap-2" onSelect={() => onChange([...cards, newHomeCard(type, cards.map((c) => c.id))])}>
                    <Icon className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden />
                    <span className="min-w-0">
                      <span className="block text-sm">{tk(`homeCards.types.${type}`)}</span>
                      <span className="block text-[11px] leading-snug text-muted-foreground">{tk(`homeCards.typeHints.${type}`)}</span>
                    </span>
                  </DropdownMenuItem>
                );
              })}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        {!allowed && cards.length > 0 && (
          <Button type="button" variant="outline" size="sm" onClick={() => onChange([])}>
            <Trash2 className="me-1 h-3.5 w-3.5" aria-hidden />{t('homeCards.removeAll')}
          </Button>
        )}
        {cards.length > 0 && translations}
      </CardContent>
    </Card>
  );
}

/** The published articles, found by title; blind to a letter's spelling and to half spaces. */
export function ArticleField({ id, label, slug, articles, disabled, error, onPick }: {
  id: string;
  /** A home card's article unless said. */
  label?: string;
  slug: string;
  articles: readonly HomeCardArticle[] | undefined;
  disabled: boolean;
  error: string | null;
  onPick: (slug: string) => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const chosen = articles?.find((a) => a.slug === slug);
  return (
    <div className="space-y-1">
      <Label htmlFor={id} className="text-xs font-medium">{label ?? t('homeCards.fields.article')}</Label>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            id={id}
            type="button"
            variant="outline"
            aria-haspopup="listbox"
            aria-invalid={!!error || undefined}
            aria-describedby={error ? `${id}-error` : undefined}
            disabled={disabled || !articles?.length}
            className="w-full justify-between font-normal"
          >
            <span className="min-w-0 truncate" dir="auto">{chosen?.title ?? (slug || t('homeCards.fields.pickArticle'))}</span>
            <ChevronsUpDown className="ms-2 h-4 w-4 shrink-0 opacity-50" aria-hidden />
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-[min(24rem,90vw)] p-0">
          <Command filter={(value, search, keywords) => defaultFilter(foldForSearch((keywords ?? []).join(' ') || value), searchable(search).joined)}>
            <CommandInput placeholder={t('homeCards.fields.searchArticle')} />
            <CommandList>
              <CommandEmpty>{t('homeCards.fields.noArticle')}</CommandEmpty>
              <CommandGroup>
                {(articles ?? []).map((a) => (
                  <CommandItem key={a.slug} value={a.slug} keywords={[a.title]} data-article={a.slug} onSelect={() => { onPick(a.slug); setOpen(false); }}>
                    <Check className={cn('me-2 h-4 w-4 shrink-0', a.slug === slug ? 'opacity-100' : 'opacity-0')} aria-hidden />
                    <span className="min-w-0 truncate" dir="auto">{a.title}</span>
                  </CommandItem>
                ))}
              </CommandGroup>
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
      {error && <p id={`${id}-error`} className="text-[11px] text-destructive">{error}</p>}
    </div>
  );
}
