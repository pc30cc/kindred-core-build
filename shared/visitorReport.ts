/**
 * The report an operator sends the platform's support about a visitor or
 * what they wrote (docs/VISITOR_BLOCKS.md). It goes into the operator's own
 * support chat, in their language, so the answer reaches them there.
 */
export const REPORT_REASONS = ['harassment', 'spam', 'sexual', 'threat', 'fraud', 'other'] as const;
export type ReportReason = (typeof REPORT_REASONS)[number];
export const REPORT_NOTE_MAX = 1000;

type ReportLanguage = 'en' | 'fa' | 'tr';

const WORDS: Record<ReportLanguage, { title: string; person: string; reason: string; chat: string; note: string; reasons: Record<ReportReason, string> }> = {
  en: {
    title: 'Report about a visitor', person: 'Visitor', reason: 'Reason', chat: 'Conversation', note: 'Details',
    reasons: { harassment: 'Harassment or insults', spam: 'Spam or advertising', sexual: 'Sexual content', threat: 'Threats or violence', fraud: 'Fraud or a scam', other: 'Something else' },
  },
  fa: {
    title: 'گزارش دربارهٔ یک بازدیدکننده', person: 'بازدیدکننده', reason: 'دلیل', chat: 'گفتگو', note: 'توضیح',
    reasons: { harassment: 'آزار یا توهین', spam: 'هرزنامه یا تبلیغ', sexual: 'محتوای جنسی', threat: 'تهدید یا خشونت', fraud: 'کلاهبرداری', other: 'مورد دیگر' },
  },
  tr: {
    title: 'Bir ziyaretçi hakkında bildirim', person: 'Ziyaretçi', reason: 'Neden', chat: 'Sohbet', note: 'Ayrıntılar',
    reasons: { harassment: 'Taciz veya hakaret', spam: 'Spam veya reklam', sexual: 'Cinsel içerik', threat: 'Tehdit veya şiddet', fraud: 'Dolandırıcılık', other: 'Başka bir şey' },
  },
};

export function reportText(input: { locale?: string | null; reason: ReportReason; note?: string | null; person?: string | null; conversationId: string }): string {
  const lang = String(input.locale || 'en').toLowerCase().slice(0, 2);
  const w = WORDS[lang === 'fa' || lang === 'tr' ? lang : 'en'];
  const note = (input.note || '').trim().slice(0, REPORT_NOTE_MAX);
  return [
    w.title,
    ...(input.person ? [`${w.person}: ${input.person.slice(0, 200)}`] : []),
    `${w.reason}: ${w.reasons[input.reason]}`,
    `${w.chat}: ${input.conversationId}`,
    ...(note ? [`${w.note}: ${note}`] : []),
  ].join('\n');
}
