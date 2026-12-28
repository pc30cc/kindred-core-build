/** The chat's menu with what is on, drawn small: the bar of a chat with its ⋯ open. */
import { Bell, Ellipsis, ExternalLink, Globe, History, Mail, MessageSquareX, Phone, PhoneIncoming, Printer, Ticket, Video, type LucideIcon } from 'lucide-react';
import { useTranslation } from '@/i18n';
import { cn } from '@/lib/utils';
import { CONTROL_WORDS } from '../../../shared/widgetControlsWords';
import { CALL_WORDS } from '../../../shared/widgetCallWords';
import { TICKET_WORDS } from '../../../shared/widgetTicketWords';
import type { MenuItemId } from './menuItems';

/** As the widget draws them (runtime.js, runtime-menu.js, runtime-window.js, runtime-calls.js). */
const ICONS: Record<MenuItemId, LucideIcon> = {
  history: History, sound: Bell, language: Globe, window: ExternalLink, ticket: Ticket, tickets: Ticket,
  voice: Phone, video: Video, callback: PhoneIncoming, pdf: Printer, transcript: Mail, end: MessageSquareX,
};

export function MenuPreview({ items }: { items: readonly MenuItemId[] }) {
  const { t, locale } = useTranslation();
  const words = CONTROL_WORDS[locale];
  const { create, mine } = TICKET_WORDS[locale];
  const { voice, video, callback } = CALL_WORDS[locale];
  const labels: Record<MenuItemId, string> = {
    history: t('chatControls.preview.history'), sound: words.sound, language: t('chatControls.preview.language'),
    window: words.window, ticket: create, tickets: mine, voice, video, callback, pdf: words.pdf, transcript: words.transcript, end: words.end,
  };
  return (
    <figure className="space-y-2" data-menu-preview>
      <figcaption className="text-xs font-medium">{t('chatControls.preview.title')}</figcaption>
      {items.length === 0 ? <p className="text-xs text-muted-foreground" data-menu-empty>{t('chatControls.preview.empty')}</p> : (
        <>
          <div className="max-w-xs rounded-2xl border border-border bg-muted/40 p-2">
            <div className="flex items-center justify-between rounded-xl bg-card px-3 py-2 shadow-sm" aria-hidden>
              <span className="flex items-center gap-2">
                <span className="h-6 w-6 rounded-full bg-primary/15" />
                <span className="h-2 w-20 rounded-full bg-muted-foreground/25" />
              </span>
              <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-muted text-foreground"><Ellipsis className="h-4 w-4" /></span>
            </div>
            <ul className="ms-auto mt-1.5 w-11/12 rounded-xl border border-border bg-popover p-1 text-popover-foreground shadow-md">
              {items.map((id) => {
                const Icon = ICONS[id];
                return (
                  <li key={id} data-menu-item={id} className={cn('flex items-center gap-2 rounded-lg px-2 py-1.5 text-xs', id === 'end' && 'text-destructive')}>
                    <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden />
                    <span className="min-w-0">{labels[id]}</span>
                  </li>
                );
              })}
            </ul>
          </div>
          <p className="text-[11px] leading-relaxed text-muted-foreground">{t('chatControls.preview.note')}</p>
        </>
      )}
    </figure>
  );
}
