/**
 * The ticket of an Inbox conversation (docs/visitor-widget/P5.md §8): the line
 * on its row and the card in its details. What the server sent is shown
 * whatever the plan says now; the status, the assignee and the unread count
 * are the conversation's own.
 */
import type { ReactNode } from 'react';
import { Copy, Ticket } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useTranslation } from '@/i18n';
import { Button } from '@/components/ui/button';
import { toast } from '@/hooks/use-toast';
import { useWorkspacePath } from '@/hooks/useWorkspace';
import { isolateBidi } from '@/lib/bidi';
import { copyText } from '@/lib/clipboard';
import { formatDateTime } from '@/lib/date';
import { TICKET_SOURCES, type ConversationTicket } from '../../../shared/visitorTickets';
import { ticketWords } from './words';

/** As it is written everywhere: left to right, with its own digits, on one line. */
const Reference = ({ children }: { children: string }) => <bdi dir="ltr" data-latin-digits="" className="whitespace-nowrap font-mono">{children}</bdi>;

export function TicketRowLine({ ticket }: { ticket: ConversationTicket }) {
  const { t, locale } = useTranslation();
  const w = ticketWords(t, locale);
  return (
    <p data-inbox="row-ticket" className="mb-1.5 flex min-w-0 items-center gap-1.5 text-[11px]" title={w('inbox.named', { reference: isolateBidi(ticket.reference), subject: isolateBidi(ticket.subject) })}>
      <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-primary/10 px-2 py-0.5 font-medium text-primary">
        <Ticket className="h-3 w-3 shrink-0" aria-hidden />
        <span className="sr-only">{w('inbox.ticket')}</span>
        <Reference>{ticket.reference}</Reference>
      </span>
      <span dir="auto" data-latin-digits="" className="min-w-0 truncate text-foreground/70">{ticket.subject}</span>
    </p>
  );
}

export function TicketCard({ ticket }: { ticket: ConversationTicket }) {
  const { t, locale } = useTranslation();
  const w = ticketWords(t, locale);
  const wsPath = useWorkspacePath();
  const earlier = ticket.follow_up_of;
  const copy = async () => {
    const copied = await copyText(ticket.reference);
    toast(copied ? { title: w('inbox.copied') } : { title: t('common.copyFailed'), variant: 'destructive' });
  };
  const fact = (name: string, children: ReactNode) => (
    <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-3">
      <dt className="text-[11px] text-muted-foreground">{w(`inbox.${name}`)}</dt>
      <dd className="ms-auto flex min-w-0 items-center text-end text-xs font-medium text-foreground">{children}</dd>
    </div>
  );
  return (
    <section data-ticket-card aria-label={w('inbox.ticket')} className="space-y-2 rounded-xl border border-border/50 bg-card/60 p-3 text-start">
      <h3 className="flex items-center gap-1.5 text-xs font-semibold text-foreground"><Ticket className="h-3.5 w-3.5 text-primary" aria-hidden />{w('inbox.ticket')}</h3>
      <p dir="auto" data-latin-digits="" className="text-[13px] font-medium leading-relaxed text-foreground [overflow-wrap:anywhere]">{ticket.subject}</p>
      <dl className="space-y-1">
        {fact('reference', (
          <>
            <Reference>{ticket.reference}</Reference>
            <Button type="button" variant="ghost" size="icon" className="-me-1.5 h-8 w-8 shrink-0 text-muted-foreground" aria-label={w('inbox.copy')} title={w('inbox.copy')} onClick={() => void copy()}>
              <Copy className="h-3.5 w-3.5" aria-hidden />
            </Button>
          </>
        ))}
        {(TICKET_SOURCES as readonly string[]).includes(ticket.source) && fact('source', <span className="min-w-0">{w(`inbox.sources.${ticket.source}`)}</span>)}
        {fact('created', <time dateTime={ticket.created_at}><bdi>{formatDateTime(ticket.created_at, { dateStyle: 'medium', timeStyle: 'short' }, locale)}</bdi></time>)}
        {earlier && fact('followUp', (
          <Link
            to={wsPath(`/inbox?c=${encodeURIComponent(earlier.conversation_id)}`)}
            aria-label={w('inbox.openEarlier', { reference: isolateBidi(earlier.reference) })}
            className="inline-flex min-h-8 items-center rounded text-primary underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Reference>{earlier.reference}</Reference>
          </Link>
        ))}
      </dl>
    </section>
  );
}
