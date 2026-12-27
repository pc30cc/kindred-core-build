/**
 * Tickets in the widget page's live preview: what visitors get of them with
 * the settings as they are being edited (`config.tickets`), and the form of a
 * visitor nobody knows yet. Null while they get none: without the plan, with
 * tickets or the chat off, before migration 452, and until the words are here.
 */
import { useMemo } from 'react';
import { usePreviewTicketWords, usePreviewWords } from '@/features/widgetForms/usePreviewLook';
import { useVisitorDepartments } from '@/hooks/useVisitorDepartments';
import type { WidgetSettings } from '@/types/models';
import { readTicketForm, ticketForm, ticketMode, type TicketKnown, type TicketMode } from '../../../shared/visitorTickets';
import { WIDGET_TICKETS_KEY } from '../../../shared/visitorWidgetPlanKeys';
import type { FormWordKey } from '../../../shared/widgetFormWords';
import type { PublicForm } from '../../../shared/widgetForms';
import type { TicketWordKey } from '../../../shared/widgetTicketWords';

/** The visitor of a preview: nothing is known of them. */
export const NOBODY: TicketKnown = { name: false, email: false, phone: false };

export interface PreviewTickets {
  mode: Exclude<TicketMode, 'off'>;
  words: Record<TicketWordKey, string>;
  form: PublicForm;
  formWords: Record<FormWordKey, string>;
  /** The workspace's own text once it was sent; '' = the widget's. */
  done: string;
}

/** `plan`: whether it has tickets, and files. */
export function usePreviewTickets(
  workspaceId: string | undefined, settings: Partial<WidgetSettings> | null | undefined, plan: { tickets: boolean; attachments: boolean }, language: string,
): PreviewTickets | null {
  const mode = ticketMode({ [WIDGET_TICKETS_KEY]: plan.tickets }, settings);
  const words = usePreviewTicketWords(language);
  const formWords = usePreviewWords(language);
  const departments = useVisitorDepartments(mode === 'off' ? undefined : workspaceId);
  const attachments = plan.attachments && settings?.attachments_enabled === true;
  const stored = settings?.ticket_form;
  return useMemo(() => {
    if (mode === 'off' || !words || !formWords) return null;
    const own = readTicketForm(stored);
    return { mode, words, formWords, done: own.done, form: ticketForm(own, { words, attachments, departments: departments ?? [], known: NOBODY }) };
  }, [mode, words, formWords, departments, attachments, stored]);
}
