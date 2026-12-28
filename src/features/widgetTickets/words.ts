/** The words of tickets (src/i18n/widgetTickets.ts), in the panel's language, and those a ticket is found by. */
import type { TranslationKey, useTranslation } from '@/i18n';
import { toPersianDigits } from '@/lib/persian-digits';
import type { ConversationTicket } from '../../../shared/visitorTickets';

type Translate = ReturnType<typeof useTranslation>['t'];
export type TicketWords = (key: string, params?: Record<string, string | number>) => string;

/** Numbers in the panel's digits: attributes are not converted by the Persian digits layer. */
export const ticketWords = (t: Translate, locale: string): TicketWords => (key, params) =>
  t(`widgetTickets.${key}` as TranslationKey, params && Object.fromEntries(
    Object.entries(params).map(([name, value]) => [name, typeof value === 'number' && locale === 'fa' ? toPersianDigits(String(value)) : value]),
  ));

/** What the Inbox's search finds a ticket by; a reference is typed with and without its dashes. */
export const ticketSearchTexts = (ticket: ConversationTicket | null | undefined): string[] =>
  (ticket ? [ticket.reference, ticket.reference.replace(/-/g, ''), ticket.subject] : []);
