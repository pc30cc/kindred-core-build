/**
 * AI Agent — a message that is plainly small talk: a greeting, a thank-you, a
 * goodbye, a yes or a no, and nothing else.
 *
 * Only such a message needs no look into the workspace's knowledge
 * (retrievalDecision.ts); one word beside it ("سلام، ساعت کاری؟") and it is a
 * question. The list may miss a greeting (the search then finds nothing much)
 * but holds no word a question could consist of. It decides no reply: the
 * model answers small talk in its own words.
 */
import { lowerCaseText } from '../../lib/lowerCase.js';

/** Written as `plain()` leaves a text: small letters, no accents, single blanks. */
const PHRASES = [
  // English
  '(?:hi|hello|hey|hiya|greetings)(?: there| again)?', 'good (?:morning|afternoon|evening|night|day)',
  'have a (?:good|nice|great) (?:day|evening|night|weekend|one)', 'how are you(?: doing)?(?: today)?', 'nice to meet you',
  '(?:many )?thanks(?: a lot| so much| very much| again)?', 'thank you(?: so much| very much| again)?', 'thx', 'cheers',
  'you too', 'youre welcome', 'no problem', 'bye(?: bye)?', 'goodbye', 'see (?:you|ya)(?: later| soon)?', 'take care',
  'ok', 'okay', 'yes', 'yeah', 'yep', 'yup', 'no', 'nope', 'nah', 'please', 'sure', 'alright', 'all right', 'great', 'perfect',
  'cool', 'nice', 'awesome', 'excellent', 'got it', 'i see', 'understood', 'thats all',
  // Persian
  'سلام(?: علیکم)?', 'علیک سلام', 'درود(?: بر شما)?', '(?:صبح|ظهر|عصر|شب|روز|وقت)(?: ?(?:شما|تون|تان))? (?:بخیر|به خیر|خوش)',
  'خسته نباش(?:ید|ین|ی)', 'خوبی(?:د|ن)?', 'خوب هستی(?:د|ن)', 'خوبم', 'چطوری(?:د|ن)?', 'حال شما(?: چطوره| چطور است| خوبه)?', 'چه خبر',
  '(?:خیلی |بسیار )?(?:ممنون(?:م|یم)?|متشکر(?:م|یم)?|مرسی|تشکر|سپاس(?:گزارم)?)(?: از (?:شما|لطفتون|لطف شما|راهنماییتون|راهنمایی شما))?',
  '(?:دستت|دستتون|دست شما) درد نکنه', 'لطف کردی(?:د|ن)?', 'خدا ?حافظ', 'خدا ?نگهدار', 'بدرود', 'فعلا', 'بای',
  'باشه', 'باش', 'اوکی(?:ه)?', 'حله', 'بله', 'بلی', 'آره', 'اره', 'نه', 'خیر', 'نخیر', 'چشم', 'حتما', 'خب',
  '(?:خیلی )?(?:خوب|عالی)(?:ه|ه است| است| بود)?', 'درسته', 'فهمیدم', 'متوجه شدم',
  // Turkish
  'merhaba(?:lar)?', 'selam(?:lar)?', 'gunaydin', 'iyi (?:gunler|aksamlar|geceler|sabahlar|calismalar|haftalar)',
  'hayirli (?:gunler|aksamlar|isler)', 'kolay gelsin', 'nasilsin(?:iz)?', 'iyiyim', '(?:cok )?tesekkur(?:ler)?(?: eder(?:im|iz))?',
  'sag ?ol(?:un(?:uz)?)?', 'eyvallah', 'rica ederim', 'hos ?ca ?kal(?:in)?', 'gorusuruz', 'gorusmek uzere',
  'tamam', 'olur', 'peki', 'evet', 'hayir', 'yok', 'anladim', '(?:cok )?(?:iyi|guzel)', 'super', 'harika', 'mukemmel',
];
const SMALL_TALK = new RegExp(`^(?:(?:${PHRASES.join('|')})(?: |$))+$`, 'u');

/** One of these says yes to what was asked or offered. "OK" does not: it closes a topic as often. */
const YES = /(?:^| )(?:yes|yeah|yep|yup|sure|please|بله|بلی|آره|اره|حتما|evet|olur)(?: |$)/u;

function plain(text: string): string {
  return lowerCaseText(text)
    .normalize('NFD').replace(/[\u0300-\u036f\u064b-\u0652]/g, '').normalize('NFC')
    .replace(/ı/g, 'i').replace(/ي/g, 'ی').replace(/ك/g, 'ک').replace(/['’]/g, '')
    // "hellooo", "سلاممم"
    .replace(/(\p{L})\1{2,}/gu, '$1')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

export function isPlainSmallTalk(text: string | null | undefined): boolean {
  const message = String(text || '').trim();
  if (message.length > 200) return false;
  const said = plain(message);
  // Nothing to look up either: an emoji, a "?".
  return said === '' || (said.length <= 80 && SMALL_TALK.test(said));
}

/**
 * Small talk that leaves nothing open: a greeting, a thank-you, a goodbye. A
 * "yes" does: it carries on what the AI asked or offered ("shall I bring in a
 * colleague?").
 */
export function asksNothing(text: string | null | undefined): boolean {
  return isPlainSmallTalk(text) && !YES.test(plain(String(text || '')));
}
