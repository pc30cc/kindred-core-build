/**
 * Super Admin → Widget settings → Visitor languages → "See it": the chat
 * widget in one language, before it is published and whatever its state is
 * (docs/visitor-widget/P2C.md §6.3). The dashboard's own live preview in every
 * template of the edition, every screen, phone and desktop. The words come
 * from the language's file in this build, so looking asks no public route,
 * saves nothing and shows nothing to a visitor.
 */
import { useMemo, useState } from 'react';
import { Monitor, Smartphone } from 'lucide-react';
import { useTranslation, type TranslationKey } from '@/i18n';
import { useBrandingContext } from '@/features/branding/BrandingContext';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { WidgetLivePreview, type PreviewView } from '@/components/app/widget/WidgetLivePreview';
import { templateDisplayName } from '@/lib/widgetTemplateNames';
import { useVisitorPack } from '@/lib/visitorPacks';
import type { AdminVisitorLanguage } from '@/hooks/useVisitorLanguages';
import type { Edition } from '../../../../shared/edition';
import { isPackLanguage } from '../../../../shared/visitorLanguages';
import { EDITION_CHAT_WIDGET_TEMPLATES, type ChatWidgetTemplateId } from '../../../../shared/widgetTemplates';
import { chatTemplateOptionDefaults, chatTemplateOptionKeys, type ChatTemplateOptions } from '../../../../shared/chatTemplateCatalog';

/** Every screen of the preview, so every word it can show is seen. */
const VIEWS: readonly PreviewView[] = ['home', 'list', 'chat', 'prechat', 'offline', 'kb'];

/**
 * The template with its defaults and one topic whose page is missing: its chip
 * reads the widget's own "talk to a person", a word of the language too.
 */
function optionsOf(id: ChatWidgetTemplateId): Record<string, unknown> {
  const options: ChatTemplateOptions = { ...chatTemplateOptionDefaults(id), topics: [{ label: '—', icon: 'chat', kind: 'link' }] };
  if (chatTemplateOptionKeys(id).includes('homeTopics')) options.homeTopics = true;
  return options as Record<string, unknown>;
}

export function VisitorLanguagePreview({ language, edition, onClose }: {
  language: AdminVisitorLanguage;
  edition: Edition;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { platformName } = useBrandingContext();
  const templates = EDITION_CHAT_WIDGET_TEMPLATES[edition].offered;
  const [templateId, setTemplateId] = useState<ChatWidgetTemplateId>(EDITION_CHAT_WIDGET_TEMPLATES[edition].default);
  const [view, setView] = useState<PreviewView>('home');
  const [device, setDevice] = useState<'phone' | 'desktop'>('phone');
  const pack = useVisitorPack(language.id);
  // Stable, so the frame is not rebuilt on every render.
  const settings = useMemo(() => ({ locale: language.id, widget_language: language.id }), [language.id]);
  const options = useMemo(() => optionsOf(templateId), [templateId]);
  const brand = platformName?.trim() || t('widgetPage.preview.brandFallback');
  const credit = useMemo(() => ({ text: '', brand, url: null }), [brand]);
  const failed = isPackLanguage(language.id) && pack === null;

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-h-[96dvh] max-w-4xl overflow-y-auto" data-language-preview={language.id}>
        <DialogHeader>
          <DialogTitle>{t('visitorLanguages.admin.look.title', { language: language.name })}</DialogTitle>
          <DialogDescription>{t('visitorLanguages.admin.look.description')}</DialogDescription>
        </DialogHeader>
        <div className="min-w-0 space-y-3">
          <div className="flex flex-wrap items-end gap-3">
            <div className="min-w-[160px] flex-1 space-y-1">
              <Label htmlFor="language-preview-template" className="text-xs">{t('visitorLanguages.admin.look.template')}</Label>
              <Select value={templateId} onValueChange={(id) => setTemplateId(id as ChatWidgetTemplateId)}>
                <SelectTrigger id="language-preview-template" className="h-9"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {templates.map((id) => <SelectItem key={id} value={id}>{templateDisplayName(t, id)}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div role="group" aria-label={t('visitorLanguages.admin.look.device')} className="flex gap-1 rounded-lg border border-border bg-secondary/40 p-1">
              {([['phone', Smartphone], ['desktop', Monitor]] as const).map(([id, Icon]) => (
                <Button key={id} type="button" size="sm" variant={device === id ? 'default' : 'ghost'} aria-pressed={device === id} className="h-7 px-2.5 text-[11px]" onClick={() => setDevice(id)}>
                  <Icon className="me-1 h-3.5 w-3.5" aria-hidden />{t(`visitorLanguages.admin.look.${id}` as TranslationKey)}
                </Button>
              ))}
            </div>
          </div>
          <div role="group" aria-label={t('visitorLanguages.admin.look.view')} className="flex flex-wrap gap-1 rounded-lg border border-border bg-secondary/40 p-1">
            {VIEWS.map((one) => (
              <Button key={one} type="button" size="sm" variant={view === one ? 'default' : 'ghost'} aria-pressed={view === one} className="h-7 flex-1 px-2 text-[11px]" onClick={() => setView(one)}>
                {t(`widgetPage.preview.view.${one}` as TranslationKey)}
              </Button>
            ))}
          </div>
          {failed ? (
            <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive">{t('visitorLanguages.admin.look.failed')}</p>
          ) : pack === undefined ? (
            <p role="status" className="px-1 py-8 text-center text-xs text-muted-foreground">{t('visitorLanguages.admin.look.loading')}</p>
          ) : (
            // The widget turns into its phone layout below 641 px, so the
            // desktop frame keeps its width and scrolls inside a small dialog.
            <div className="overflow-x-auto">
              <div data-preview-device={device} className={device === 'phone' ? 'mx-auto w-full max-w-[390px]' : 'min-w-[720px]'} style={{ height: 700 }}>
                <WidgetLivePreview
                  settings={settings}
                  workspaceName={brand}
                  platformName={brand}
                  poweredBy={credit}
                  view={view}
                  onViewChange={setView}
                  templateId={templateId}
                  templateOptions={options}
                />
              </div>
            </div>
          )}
          <p className="text-[11px] leading-relaxed text-muted-foreground">
            {t('visitorLanguages.admin.look.samples')} {t('visitorLanguages.admin.look.noCall')}
          </p>
        </div>
      </DialogContent>
    </Dialog>
  );
}
