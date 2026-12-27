/**
 * The words of the e-mail that tells a visitor there is a reply
 * (`visitor_reply_notice`, server/services/visitorReplyEmail.ts), of its
 * footer and of the page its "stop" link opens. English, Persian and Turkish
 * are written here; every other visitor language is the `mail` section of its
 * pack, held to these keys by scripts/build/widgetLocales.mjs. The rows of
 * migrations 310 and 461e say the template's part of them (guard:
 * src/test/email/visitorMailRows.test.ts); the Super Admin's own wording of a
 * row is the one that is sent.
 *
 * The mail never carries the reply, the visitor's name or anything they typed:
 * no word here may ask for it. {workspace} and {site} are the only names.
 *
 * Pure, without imports. The table is a plain literal: a build script reads it.
 */
export type VisitorMailWordLocale = 'en' | 'fa' | 'tr';

export type VisitorMailWordKey =
  /** The template: subject {site}, heading, one sentence {workspace} {site}, the button, the note under it. */
  | 'subject' | 'heading' | 'body' | 'action' | 'note'
  /** The footer: why this mail {site}, and the link's words. */
  | 'why' | 'stop'
  /** The page of the link. */
  | 'pageTitle' | 'pageQuestion' | 'pageDone' | 'pageInvalid' | 'pageFailed';

export type VisitorMailWords = Readonly<Record<VisitorMailWordKey, string>>;

export const VISITOR_MAIL_WORDS: Readonly<Record<VisitorMailWordLocale, VisitorMailWords>> = {
  en: {
    subject: 'Your message on {site} has a reply',
    heading: 'Your message has a reply',
    body: '{workspace} replied to the message you sent on {site}.',
    action: 'Read the reply on the site',
    note: 'To read the reply, open the site on the same device and browser you wrote from. The reply is in the site’s chat window.',
    why: 'You get this email because this address was given in the chat on {site}.',
    stop: 'Stop these emails',
    pageTitle: 'Reply emails',
    pageQuestion: 'Stop emails telling you that this site replied to your message?',
    pageDone: 'Done. This site will no longer email this address about replies.',
    pageInvalid: 'This link has expired or is not valid.',
    pageFailed: 'That did not work. Please try again in a few minutes.',
  },
  fa: {
    subject: 'به پیام شما در {site} پاسخ داده شد',
    heading: 'به پیام شما پاسخ داده شد',
    body: '{workspace} به پیامی که در سایت {site} فرستاده بودید پاسخ داده است.',
    action: 'مشاهده‌ی پاسخ در سایت',
    note: 'برای دیدن پاسخ، سایت را با همان دستگاه و مرورگری باز کنید که پیام را با آن فرستادید؛ پاسخ در پنجره‌ی گفتگوی سایت است.',
    why: 'این ایمیل را دریافت می‌کنید چون این نشانی در گفتگوی سایت {site} وارد شده است.',
    stop: 'دیگر نفرست',
    pageTitle: 'ایمیل‌های پاسخ',
    pageQuestion: 'وقتی این سایت به پیام شما پاسخ می‌دهد، دیگر ایمیلی فرستاده نشود؟',
    pageDone: 'انجام شد. این سایت دیگر برای پاسخ‌ها به این نشانی ایمیل نمی‌فرستد.',
    pageInvalid: 'این پیوند منقضی شده یا معتبر نیست.',
    pageFailed: 'انجام نشد. چند دقیقه‌ی دیگر دوباره امتحان کنید.',
  },
  tr: {
    subject: '{site} üzerindeki mesajınıza yanıt geldi',
    heading: 'Mesajınıza yanıt geldi',
    body: '{workspace}, {site} sitesinden gönderdiğiniz mesaja yanıt verdi.',
    action: 'Yanıtı sitede oku',
    note: 'Yanıtı okumak için siteyi mesajı yazdığınız cihaz ve tarayıcıda açın. Yanıt, sitenin sohbet penceresinde.',
    why: 'Bu e-postayı, bu adres {site} sitesindeki sohbette verildiği için alıyorsunuz.',
    stop: 'Bu e-postaları durdur',
    pageTitle: 'Yanıt e-postaları',
    pageQuestion: 'Bu site mesajınıza yanıt verdiğinde gönderilen e-postalar durdurulsun mu?',
    pageDone: 'Tamam. Bu site artık yanıtlar için bu adrese e-posta göndermeyecek.',
    pageInvalid: 'Bu bağlantının süresi dolmuş ya da geçersiz.',
    pageFailed: 'Olmadı. Lütfen birkaç dakika sonra yeniden deneyin.',
  },
};

export interface VisitorMailTemplateRow { subject: string; html: string; text: string }

/**
 * The template's row from its words, in the shape of migration 310's. A right
 * to left language keeps the site's address and the workspace's name whole (`isolate`): <bdi> in the
 * HTML, isolates in the subject and the plain text.
 */
export function visitorReplyTemplateRow(words: Pick<VisitorMailWords, 'subject' | 'heading' | 'body' | 'action' | 'note'>, isolate = false): VisitorMailTemplateRow {
  const html = (text: string) => (isolate ? text.replace(/\{(?:site|workspace)\}/g, '<bdi>$&</bdi>') : text);
  const plain = (text: string) => (isolate ? text.replace(/\{(?:site|workspace)\}/g, '\u2068$&\u2069') : text);
  return {
    subject: plain(words.subject),
    html: `<div class="preheader">${html(words.body)}</div><h1>${words.heading}</h1><p>${html(words.body)}</p>`
      + `<p class="action"><a href="{action_url}">${words.action}</a></p><p class="note">${words.note}</p>`,
    text: `${plain(words.body)}\n\n${words.action}: {action_url}\n\n${words.note}`,
  };
}
