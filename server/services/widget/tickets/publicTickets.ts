/**
 * What GET /api/widget/config says of tickets (docs/visitor-widget/P5.md §4):
 * how they are offered, and the words and stylesheets they need. The whole key
 * is absent while they are off. No form, no department and no ticket is ever
 * in it: those are read once a visitor opens them (GET /api/widget/tickets).
 */
import { ticketMode, type PublicTicketsConfig } from '../../../../shared/visitorTickets.js';
import type { WidgetEntitlements } from '../entitlements.js';
import { visitorFormWords, visitorTicketWords } from '../visitorWords.js';

export function publicTicketsConfig(input: {
  entitlements: Pick<WidgetEntitlements, 'features'> | null | undefined;
  settings: Readonly<Record<string, unknown>> | null | undefined;
  language: string;
  styleUrl: string | null;
  formStyleUrl: string | null;
}): PublicTicketsConfig | null {
  const mode = ticketMode(input.entitlements?.features, input.settings);
  return mode === 'off' ? null : {
    mode, words: visitorTicketWords(input.language).words, formWords: visitorFormWords(input.language).words,
    styleUrl: input.styleUrl, formStyleUrl: input.formStyleUrl,
  };
}
