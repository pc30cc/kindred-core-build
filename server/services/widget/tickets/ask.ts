/**
 * The ticket form as one visitor is asked it now (docs/visitor-widget/P5.md
 * §5): in the language they read, without what the workspace knows of them
 * already, with the departments and the files of this moment.
 */
import type { Response } from 'express';
import { ticketForm, type TicketFormSetting, type TicketKnown } from '../../../../shared/visitorTickets.js';
import type { PublicForm } from '../../../../shared/widgetForms.js';
import { resolveWidgetVisibleDepartments } from '../../calls/departments.js';
import { NO_CONTENT_TEXTS, publishedItemTexts } from '../../contentTranslation/resolve.js';
import { ANON_CONTACT_NAME } from '../anonymousContact.js';
import { answerLanguage, answerTexts, type AnswerLanguage } from '../answerLanguage.js';
import type { AvailabilitySnapshot } from '../availability.js';
import { unverifiedKey } from '../claimedIdentity.js';
import { getWorkspaceWidgetSnapshot, type WorkspaceWidgetSnapshot } from '../configSnapshot.js';
import type { FormVisitor } from '../forms/submissions.js';
import { findVisitorContact } from '../visitorContact.js';
import { visitorTicketWords } from '../visitorWords.js';

export interface TicketVisitor extends FormVisitor {
  /** The SIGNED id: a ticket is nobody's without it. */
  visitorId: string;
  res: Response;
}

/** How this visitor is spoken to: their language, and the owner's own texts in it. */
export interface TicketVoice {
  snap: WorkspaceWidgetSnapshot;
  language: AnswerLanguage;
  own(field: 'title' | 'intro' | 'done', original: string): string;
}

export async function ticketVoice(visitor: TicketVisitor, setting: TicketFormSetting, asked: unknown): Promise<TicketVoice> {
  const { config, workspaceId } = visitor;
  const snap = await getWorkspaceWidgetSnapshot(config, workspaceId);
  const language = await answerLanguage(config, visitor.req, snap, asked);
  const texts = setting.title || setting.intro || setting.done
    ? await publishedItemTexts(config, { workspaceId, language: language.id, kind: 'widget_ticket_form' }) : NO_CONTENT_TEXTS;
  return { snap, language, own: (field, original) => texts.text('widget_ticket_form', '', field, original) };
}

/** Away with `hide_widget` the workspace takes no message at all, as POST /offline-messages has it. */
export const takesNothing = (now: Pick<AvailabilitySnapshot, 'state' | 'offline_mode'>): boolean =>
  now.state === 'offline' && now.offline_mode === 'hide_widget';

export interface TicketAsk {
  form: PublicForm;
  known: TicketKnown;
  /** The visitor's own contact, which what they type is written to. */
  contactId: string | null;
  /** The departments a ticket may go to, whether they are asked or not. */
  departmentIds: string[];
}

interface OwnContact { id: string; name: string | null; email: string | null; phone: string | null; metadata: Record<string, unknown> | null }

export async function askTicket(visitor: TicketVisitor, voice: TicketVoice, setting: TicketFormSetting): Promise<TicketAsk> {
  const { config, sb, workspaceId } = visitor;
  const [texts, departments, own] = await Promise.all([
    answerTexts(config, workspaceId, voice.snap, voice.language.id),
    resolveWidgetVisibleDepartments(config, workspaceId, 'chat'),
    findVisitorContact<OwnContact>(sb, workspaceId, visitor.visitorId, 'id, name, email, phone, metadata'),
  ]);
  // A claim counts: they said it themselves.
  const given = (column: 'email' | 'phone') => !!(own?.[column] || own?.metadata?.[unverifiedKey(column)]);
  const known = { name: !!own?.name && own.name !== ANON_CONTACT_NAME, email: given('email'), phone: given('phone') };
  return {
    known,
    form: ticketForm(setting, {
      words: visitorTicketWords(voice.language.id).words,
      attachments: voice.snap.settings?.attachments_enabled === true,
      departments: departments.map((d) => ({ id: d.id, label: texts.text('department', d.id, 'name', d.name) })),
      known,
      text: voice.own,
    }),
    contactId: own?.id ?? null,
    departmentIds: departments.map((d) => d.id),
  };
}
