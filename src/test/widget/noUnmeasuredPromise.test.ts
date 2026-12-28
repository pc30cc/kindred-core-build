/**
 * No word either widget ships promises a speed nobody measured, in any of the
 * twenty languages (owner, 2026-12-25; docs/visitor-widget/P2C.md §3): not in
 * the widgets' own dictionaries (en, fa, tr), not in a language pack, not as
 * the call widget's texts are shown in the panel, not in what the server says
 * for the team in a chat of its own accord (the AI's hand-over, the bots'
 * built-in texts). A time stands only in the sentences that carry a measured
 * number (`{n}`, `{min}`).
 *
 * What a visitor asks for ("as soon as possible", a callback's time) and what
 * a sentence says of something else ("try again in a moment") are no promise
 * and are named below, so a new such word is looked at.
 *
 * @vitest-environment node
 */
import { describe, expect, it } from 'vitest';
import { readPack, readWidgetWords } from '../../../scripts/build/widgetLocales.mjs';
import { PACK_SECTIONS, type WidgetWords } from '../../../shared/visitorLanguagePack';
import { VISITOR_LANGUAGES } from '../../../shared/visitorLanguages';
import { WIDGET_TEXT_KEYS } from '../../lib/callWidgetTexts';
import { pickLimitHandoffMessage } from '../../../server/services/ai-agent/limitHandoff';
import { pickHandoffAck } from '../../../server/services/ai-agent/engine/helpers';
import { pickHandoffOfflineMessage, pickTemplate, type TemplateKey } from '../../../server/services/ai-agent/runtime/templates';
import { defaultTelegramSettings } from '../../../server/services/channels/telegram/settings';
import { defaultFallbackMessage, defaultHandoffMessage, defaultHandoffPrechatMessage, defaultIntro } from '../../pages/app/ai-agent/persona/defaults';

const REFERENCE = readWidgetWords() as WidgetWords;

/** Any of these, as whole words: a letter before or after makes it another word. */
const words = (...list: string[]) => new RegExp(`(?<![\\p{L}\\p{M}])(?:${list.join('|')})(?![\\p{L}\\p{M}])`, 'iu');
/** The same for a language written without spaces, or whose words take their prefix joined. */
const parts = (...list: string[]) => new RegExp(list.join('|'), 'u');

/** "in a few minutes", "soon", "shortly", "quickly", "right away", as each language says it. */
const SOON: Record<string, RegExp> = {
  en: words('few minutes', 'shortly', 'soon', 'fast', 'faster', 'quickly', 'right away', 'in minutes', 'in a moment', 'instantly'),
  fa: words('چند دقیقه', 'چند لحظه', 'به‌زودی', 'به زودی', 'سریع', 'سریع‌تر', 'بلافاصله', 'فوراً'),
  tr: words('birkaç dakika', 'kısa sürede', 'kısa süre içinde', 'yakında', 'birazdan', 'hızlıca', 'çabucak', 'anında', 'hemen'),
  ar: words('بضع دقائق', 'دقائق قليلة', '[وف]?قريب[ًا]+', 'بسرعة', 'سريع[ًا]+', 'فور[ًا]+', 'على الفور', 'بعد قليل', 'لحظات'),
  de: words('wenigen Minuten', 'in Kürze', 'gleich', 'schnell', 'bald', 'demnächst', 'umgehend', 'sofort'),
  fr: words('quelques minutes', 'quelques instants', 'rapidement', 'bientôt', 'vite', 'sous peu', 'tout de suite'),
  es: words('unos minutos', 'pocos minutos', 'en breve', 'enseguida', 'pronto', 'rápido', 'rápidamente', 'en un momento'),
  it: words('pochi minuti', 'a breve', 'tra poco', 'presto', 'rapidamente', 'subito'),
  'pt-BR': words('poucos minutos', 'em breve', 'logo', 'rapidamente', 'está chegando', 'em instantes'),
  nl: words('enkele minuten', 'paar minuten', 'snel', 'binnenkort', 'zo', 'zo meteen', 'direct'),
  ru: words('несколько минут', 'скоро', 'быстро', 'вскоре', 'сейчас же', 'сразу'),
  uk: words('кілька хвилин', 'скоро', 'швидко', 'незабаром', 'одразу'),
  pl: words('kilka minut', 'kilku minut', 'wkrótce', 'szybko', 'niedługo', 'za chwilę', 'zaraz'),
  hi: words('कुछ मिनट', 'कुछ ही मिनट', 'जल्द', 'जल्दी', 'तुरंत', 'थोड़ी देर में'),
  'zh-Hans': parts('几分钟', '很快', '尽快', '马上', '立刻', '即将'),
  ja: parts('数分', 'まもなく', 'すぐ', '早急'),
  ko: words('몇 분', '몇 분 안에', '곧', '빠르게', '바로', '잠시 후'),
  he: words('כמה דקות', 'בקרוב', 'מהר', 'מיד', 'תוך רגע', 'עוד מעט'),
  id: words('beberapa menit', 'segera', 'cepat', 'sebentar lagi'),
  ur: words('چند منٹ', 'جلد', 'جلدی', 'فوراً', 'تھوڑی دیر میں'),
};

/** Sentences with such a word that promise nothing about the team's answer. */
const NO_PROMISE: Record<string, string> = {
  'core.prechatSubtitle': 'why the details are asked, compared with not giving them',
  'core.handoffPrechatSubtitle': 'the same',
  'core.kbLoadError': 'when to try again',
  'core.kbLoadErrorNoChat': 'when to try again',
  'core.csErrProviderNotReady': 'when to try again',
  'core.formRate': 'when to try again',
  'shop.wait': 'the same words',
  'core.msgFailRate': 'when the widget sends again by itself',
  'core.ciExpiringSoon': 'the invitation ends',
  'core.fallbackSentTransitioning': '"we may be back sooner": no time',
  'core.routingNoAgentAvailable': '"as soon as someone is back": no time',
  'core.routingAllBusy': '"as soon as someone is free": no time',
  'core.homeReplySlow': '"as soon as we are back": no time',
  'core.offlineIntro': '"as soon as we can": no time',
  'core.homeReplyEstimate': 'the measured time',
  'core.homeReplyEstimateHour': 'the measured time',
  'core.ciAriaJoinAudio': 'a button: the call is on',
  'core.ciAriaJoinVideo': 'a button: the call is on',
  'call.talk_now': 'a button',
  'call.err_too_fast': 'the visitor was fast',
  'call.asap': 'what the visitor asks for',
  'call.asap_option': 'what the visitor asks for',
  'call.error_callback_hint': '"as soon as possible": no time',
  'ai.assistFirst': 'the assistant may settle it here, compared with waiting for a person',
  'mail.pageFailed': 'when to try again',
};

/** Every word of a language, as `section.key` → text. */
function wordsOf(id: string): [string, string][] {
  const pack = ['en', 'fa', 'tr'].includes(id) ? null : (readPack(id) as unknown as Record<string, Record<string, string>>);
  return PACK_SECTIONS.flatMap((s) => Object.entries(pack ? pack[s] : REFERENCE[s][id]).map(([key, text]) => [`${s}.${key}`, String(text)] as [string, string]));
}

it('covers every visitor language', () => {
  expect(Object.keys(SOON).sort()).toEqual(VISITOR_LANGUAGES.map((l) => l.id).sort());
});

describe.each(VISITOR_LANGUAGES.map((l) => l.id))('%s', (id) => {
  it('promises no speed', () => {
    const all = wordsOf(id);
    expect(all.length).toBeGreaterThan(600);
    expect(all.filter(([at, text]) => SOON[id].test(text) && !(at in NO_PROMISE))).toEqual([]);
  });

  it('has none of the retired sentences, and the words that took their place', () => {
    const all = Object.fromEntries(wordsOf(id));
    expect(all['core.homeReplyFast']).toBeUndefined();
    expect(all['t1.reply']).toBeUndefined();
    expect(all['core.homeReplyFrom']).toContain('{time}');
    expect(all['core.homeReplyUnknown'].trim()).not.toBe('');
  });
});

it('the call widget\'s texts in the panel are the widget\'s own', () => {
  for (const text of WIDGET_TEXT_KEYS) {
    for (const id of ['en', 'fa', 'tr'] as const) {
      expect(SOON[id].test(text.placeholder[id]) && !(`call.${text.key}` in NO_PROMISE), `${text.key} ${id}`).toBe(false);
      if (text.key === 'callback_intro') expect(text.placeholder[id]).toBe(REFERENCE.call[id].callback_intro);
    }
  }
});

/** What the server says to a visitor for the team, unless the owner wrote it; and the panel's placeholders for those. */
const TEMPLATES: TemplateKey[] = ['greeting', 'handoff', 'no_answer_handoff', 'pricing_safe_guidance', 'trigger_fallback', 'off_topic_decline'];
function serverTexts(id: 'en' | 'fa' | 'tr'): Record<string, string> {
  return {
    limit: pickLimitHandoffMessage(id, 'no_credits'),
    ack: pickHandoffAck(id, ''),
    offlineWithContact: pickHandoffOfflineMessage(id, true),
    offlineNoContact: pickHandoffOfflineMessage(id, false),
    ...Object.fromEntries(TEMPLATES.map((key) => [`template.${key}`, pickTemplate(key, id)])),
    ...Object.fromEntries(Object.entries(defaultTelegramSettings().locales[id]).map(([key, text]) => [`bot.${key}`, text])),
    'panel.intro': defaultIntro(id, 'Nilo'),
    'panel.handoff': defaultHandoffMessage(id),
    'panel.fallback': defaultFallbackMessage(id),
    'panel.handoffPrechat': defaultHandoffPrechatMessage(id),
  };
}
const SERVER_NO_PROMISE: Record<string, string> = {
  'bot.offlineNotice': '"as soon as someone is back": no time',
  'panel.handoffPrechat': 'why the details are asked, compared with not giving them',
};

it.each(['en', 'fa', 'tr'] as const)('%s: what the server says for the team in a chat promises no speed', (id) => {
  const texts = serverTexts(id);
  // And "right now", "at the first opportunity", "as soon as", as these texts once said it.
  const more = { en: words('as soon as', 'right now I'), fa: words('همین الان', 'در اولین فرصت', 'هرچه سریع‌تر'), tr: words('şimdi hemen', 'ilk fırsatta', 'en kısa') }[id];
  expect(Object.entries(texts).filter(([at, text]) => (SOON[id].test(text) || more.test(text)) && !(at in SERVER_NO_PROMISE))).toEqual([]);
  // The panel shows as the placeholder what the server says.
  expect(texts['panel.handoff']).toBe(texts['template.handoff']);
  expect(texts.ack).toBe(texts['template.handoff']);
});
