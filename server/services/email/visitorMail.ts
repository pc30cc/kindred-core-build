/**
 * The mails a visitor of a site gets, and the language they may be in: any
 * registry language of shared/visitorLanguages.ts (docs/visitor-widget/P2E.md
 * §8). Every other mail goes to a person of a team or an account and keeps
 * the platform's languages, whatever a caller sends (EmailRequest.visitorLanguage).
 *
 * Small on purpose: the email core imports it.
 */
import { visitorLanguage } from '../../../shared/visitorLanguages.js';

/** Mails a visitor gets: the reply notice, and the transcript and the rating reminder (switched off, shared/visitorEmail.ts). */
export const VISITOR_EMAIL_SLUGS: readonly string[] = ['visitor_reply_notice', 'visitor_conversation_transcript', 'visitor_rating_reminder'];

/** The registry's id of `value`, for a visitor's mail; null for any other mail and any other language. */
export function visitorMailLocale(slug: unknown, value: unknown): string | null {
  return typeof slug === 'string' && VISITOR_EMAIL_SLUGS.includes(slug) ? visitorLanguage(value)?.id ?? null : null;
}
