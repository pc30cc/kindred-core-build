/**
 * "Please answer in German": the language a visitor asks to be answered in,
 * read without a model (docs/visitor-widget/P2E.md §3). A message in English,
 * Persian or Turkish is often answered without the reading that would say it,
 * and a reading can fail; where there was one, its word counts instead.
 *
 * A language named for another reason ("does your bot answer in German?", "is
 * the guide in French?") is no request. In doubt it is none: the visitor's own
 * language then decides, as for every message.
 *
 * Pure. No lookbehind; every gap between two words is bounded.
 */
import { VISITOR_LANGUAGE_IDS } from './visitorLanguages.js';

/** Names the language data does not have: the short ones, and Chinese's written forms. */
const MORE_NAMES: Record<string, string> = {
  en: '英文 inglês', de: '德文', fr: '法文', es: '西班牙文 castellano', 'zh-Hans': '中文 汉语 漢語 chinese çince چینی mandarin', ja: '日文', ko: '韩文', ru: '俄文', ar: '阿拉伯文', fa: 'farsi persian', 'pt-BR': 'portuguese portugiesisch português portugués portugais portoghese portekizce پرتغالی',
};
/** Languages whose names end by case («немецкий», «на немецком», "po niemiecku"). */
const STEMS = ['ru', 'uk', 'pl'];

const plain = (text: string): string => text.normalize('NFC').toLowerCase()
  .replace(/i̇/g, 'i').replace(/[\u064b-\u0652\u0640]/g, '').replace(/ي/g, 'ی').replace(/ك/g, 'ک')
  .replace(/[^\p{L}\p{M}]+/gu, ' ').trim();

let named: ReadonlyArray<readonly [string, RegExp]> | undefined;
/** Each visitor language and its names in all of them. */
function names(): NonNullable<typeof named> {
  if (named) return named;
  return (named = VISITOR_LANGUAGE_IDS.map((id) => {
    const all = new Set((MORE_NAMES[id] ?? '').split(' ').filter(Boolean).map(plain));
    for (const locale of VISITOR_LANGUAGE_IDS) {
      const of = new Intl.DisplayNames([locale], { type: 'language', fallback: 'none' });
      const name = plain(of.of(id.split('-')[0]) ?? '');
      if (!name) continue;
      // The adjective without its ending: «немецк», «німецьк», "niemieck".
      if (STEMS.includes(locale)) all.add(`${name.split(' ')[0].replace(/(?:ий|а|i|y)$/u, '')}\\p{L}{0,4}`);
      else all.add(name);
    }
    const dense = [...all].filter((n) => /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(n));
    const spaced = [...all].filter((n) => !dense.includes(n));
    return [id, new RegExp(`(?:^| )(?:(?:ال|بال|ب|ל|ב)?(?:${spaced.join('|')})(?:da|de|e|ca|ه)?)(?= |$)|${dense.join('|')}`, 'u')] as const;
  }));
}

/** To the one who answers, in the languages answered without a reading. */
const ASKED = [
  // "please reply in …", "can you speak …?", "answer me in …"
  '(?:^|(?:^| )(?:please|kindly|pls|plz|can you|could you|would you|will you|can we|could we|let s|do you|want you to|like you to|and|but|now|just) )(?:please )?(?:answer|reply|respond|write|speak|talk|continue|switch|chat|explain|say)(?: (?:it|this|that|to|me|us|my|question|back|everything|only|always|here|with|the|rest|again|over)){0,4}(?: in| to)?(?: simplified)? {L}',
  '(?:i|we) (?:want|need|prefer|would like|d like) (?:an? |the |your |my )?(?:answers?|repl(?:y|ies)|responses?) in {L}',
  // «لطفاً به … جواب بده», «میشه … صحبت کنیم؟»
  '(?:(?:به|با) )?(?:زبان )?{L} (?:\\S+ ){0,2}(?:جواب|پاسخ|صحبت|حرف|چت|ادامه|بنویس\\S*|بگو\\S*|توضیح)(?: ?(?:بد\\S*|می ?د\\S*|کن\\S*|می ?کن\\S*|بزن\\S*|لطفا))?',
  '(?:جواب|پاسخ) (?:\\S+ ){0,2}(?:به|با) (?:زبان )?{L}',
  // "… cevap ver", "… konuşabilir miyiz"
  '{L} (?:olarak |dilinde )?(?:cevap|yanıt|yaz|konuş|devam|anlat|açıkla)\\S*',
].map((s) => s.replace('{L}', '≡'));

/** Any language: a word for answering near the name. */
const ANSWERS = '(?:antwort\\p{L}*|schreib\\p{L}*|sprech\\p{L}*|sprich|rede[nt]?|weiter|répon\\p{L}*|écri\\p{L}*|parl\\p{L}*|continu\\p{L}*|respond\\p{L}*|respuesta|resposta|contest\\p{L}*|escrib\\p{L}*|escrev\\p{L}*|habl\\p{L}*|fal[aeo]\\p{L}*|rispo\\p{L}*|scriv\\p{L}*|antwoord\\p{L}*|schrijf\\p{L}*|spreek|praat|отвеч\\p{L}*|ответ\\p{L}*|пиш\\p{L}*|напиш\\p{L}*|говор\\p{L}*|відпов\\p{L}*|odpowi\\p{L}*|odpis\\p{L}*|pisz\\p{L}*|mów\\p{L}*|اجب\\p{L}*|أجب\\p{L}*|اکتب\\p{L}*|تحدث|رد|جاوب\\p{L}*|الرد|الاجابة|الإجابة|תענ\\p{L}*|ענה|לענות|כתוב|תכתוב|דבר|תדבר\\p{L}*|जवाब|उत्तर|लिख\\S*|बात|جواب|لکھ\\S*|بات|jawab\\p{L}*|balas\\p{L}*|tulis\\p{L}*|bicara\\p{L}*)';
const NEAR = `(?:^| )${ANSWERS} (?:\\S+ ){0,4}≡|≡(?: \\S+){0,4} ${ANSWERS}(?= |$)`;
const DENSE = /回答|回复|回覆|答复|说|說|交流|沟通|答え|返信|回答|話|返事|답|말씀|말해|이야기/u;
const PLEASE = '(?:please|pls|plz|bitte|svp|s il (?:vous|te) plaît|por favor|per favore|alstublieft|graag|пожалуйста|будь ласка|proszę|لطفا|لطفاً|lütfen|कृपया|من فضلك|لو سمحت|בבקשה|براہ کرم|tolong|dong)';
/** "In English, please", and nothing else. */
const SHORT = `^(?:(?:${PLEASE} )(?:(?:in|auf|en|em|на|по|po|به|dalam|w) )?≡|(?:(?:in|auf|en|em|на|по|po|به|dalam|w) )?≡ ${PLEASE}|(?:in|auf|en|em|на|по|po|به|dalam|w) ≡)$`;

/** Said of the product, its people or its texts. */
const ABOUT = /(?:^| )(?:chat ?bots?|bots?|robots?|widgets?|agents?|customers?|visitors?|users?|clients?|articles?|guides?|docs?|documentation|website|site|page|app|email|emails|template|manual|invoice|kunden|besucher|webseite|website|anleitung|clientes|visitantes|clienti|visiteurs|klanten|клиент\p{L}*|бот\p{L}*|сайт\p{L}*|klien\p{L}*|müşteri\p{L}*|ziyaretçi\p{L}*|site(?:niz|si)?\p{L}*|yapay zeka|asistan|ربات|بات|ویجت|سایت|مشتری\p{L}*|کاربر\p{L}*|هوش مصنوعی|مقاله|راهنما|البوت|العملاء|الموقع|הבוט|האתר|הלקוחות)(?= |$)|机器人|客户|客戶|访客|网站|ボット|サイト|お客様|봇|고객|사이트/u;

/** The visitor language this message asks to be answered in, or null. */
export function requestedAnswerLanguage(text: string): string | null {
  const said = plain(text.slice(0, 600));
  if (!said || said.length > 400 || ABOUT.test(said)) return null;
  // The last language named is the one asked for: "not in English, in German".
  let found: { id: string; at: number } | null = null;
  for (const [id, name] of names()) {
    const hit = name.exec(said);
    if (!hit) continue;
    const marked = `${said.slice(0, hit.index)}${hit[0].startsWith(' ') ? ' ' : ''}≡${said.slice(hit.index + hit[0].length)}`;
    const asks = ASKED.some((a) => new RegExp(a.includes('(?:^|') ? a : `(?:^| )${a}`, 'u').test(marked))
      || new RegExp(NEAR, 'u').test(marked) || new RegExp(SHORT, 'u').test(marked)
      || (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Hangul}]/u.test(marked) && (DENSE.test(marked) || /^(?:请|請)?用≡$|^≡(?:で|로)(?:お願いします| 부탁\S*)?$/u.test(marked)));
    if (asks && (!found || hit.index > found.at)) found = { id, at: hit.index };
  }
  return found?.id ?? null;
}
