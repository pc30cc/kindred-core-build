/**
 * The words of the one e-mail that asks a visitor to rate a chat the AI
 * solved, a day after it ended (`visitor_rating_reminder`,
 * docs/visitor-widget/P6.md §9.2), and of the page its "stop" link opens.
 * Its footer is the reply mail's (shared/visitorMailWords.ts `why`, `stop`).
 *
 * As the reply mail, it never says what the chat was about, who answered or
 * anything the visitor typed: {workspace} and {site} are the only names. It
 * is kept in the platform's three languages, like the transcript.
 *
 * Migration 453 gives a database these words as its rows (guard:
 * src/test/email/ratingMailRows.test.ts). Pure.
 */
import { visitorReplyTemplateRow, type VisitorMailTemplateRow } from './visitorMailWords.js';

export type RatingMailLocale = 'en' | 'fa' | 'tr';
export interface RatingMailWords {
  /** The template: subject {site}, heading, one sentence {workspace} {site}, the button, the note under it. */
  readonly subject: string;
  readonly heading: string;
  readonly body: string;
  readonly action: string;
  readonly note: string;
  /** The page of the "stop" link; it stops the reply mail too (one list, visitor_email_optouts). */
  readonly pageTitle: string;
  readonly pageQuestion: string;
  readonly pageDone: string;
}

export const RATING_MAIL_SLUG = 'visitor_rating_reminder';

export const RATING_MAIL_WORDS: Readonly<Record<RatingMailLocale, RatingMailWords>> = {
  en: {
    subject: 'How was your chat on {site}?',
    heading: 'How was your chat?',
    body: 'You recently chatted with {workspace} on {site}. If you have a moment, please rate that chat.',
    action: 'Open the site',
    note: 'To rate it, open the site on the same device and browser you wrote from. The question is at the end of that chat, in the site’s chat window. You will get no other reminder about it.',
    pageTitle: 'Emails about your chats',
    pageQuestion: 'Stop this site from emailing you about your chats?',
    pageDone: 'Done. This site will no longer email this address about your chats.',
  },
  fa: {
    subject: 'گفتگوی شما در {site} چطور بود؟',
    heading: 'گفتگوی شما چطور بود؟',
    body: 'شما به‌تازگی در سایت {site} با {workspace} گفتگو کردید. اگر فرصت دارید، به آن گفتگو امتیاز بدهید.',
    action: 'باز کردن سایت',
    note: 'برای امتیاز دادن، سایت را با همان دستگاه و مرورگری باز کنید که پیام را با آن فرستادید؛ سؤال امتیاز در پایان همان گفتگو، در پنجره‌ی گفتگوی سایت است. یادآوری دیگری برای آن فرستاده نمی‌شود.',
    pageTitle: 'ایمیل‌های گفتگو',
    pageQuestion: 'این سایت دیگر درباره‌ی گفتگوهایتان به شما ایمیل نفرستد؟',
    pageDone: 'انجام شد. این سایت دیگر درباره‌ی گفتگوهایتان به این نشانی ایمیل نمی‌فرستد.',
  },
  tr: {
    subject: '{site} sitesindeki sohbetiniz nasıldı?',
    heading: 'Sohbetiniz nasıldı?',
    body: 'Kısa süre önce {site} sitesinde {workspace} ile sohbet ettiniz. Vaktiniz varsa o sohbeti değerlendirin.',
    action: 'Siteyi aç',
    note: 'Değerlendirmek için siteyi mesajı yazdığınız cihaz ve tarayıcıda açın. Soru, sitenin sohbet penceresinde, o sohbetin sonunda. Bunun için başka hatırlatma almayacaksınız.',
    pageTitle: 'Sohbetlerinizle ilgili e-postalar',
    pageQuestion: 'Bu site size sohbetlerinizle ilgili e-posta göndermeyi durdursun mu?',
    pageDone: 'Tamam. Bu site artık bu adrese sohbetlerinizle ilgili e-posta göndermeyecek.',
  },
};

/** The template's row, in the shape of the reply mail's. */
export const ratingMailTemplateRow = (words: RatingMailWords): VisitorMailTemplateRow => visitorReplyTemplateRow(words);
