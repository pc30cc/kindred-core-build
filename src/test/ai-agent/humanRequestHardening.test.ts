/**
 * P0 — canonical HumanRequest resolver hardening.
 *
 * Short questions that merely MENTION a human role must never authorize a
 * transfer; bare role requests still must.
 */
import { describe, it, expect } from 'vitest';
import { looksLikeAiRejection } from '../../../server/services/ai-agent/handoffPolicy.js';
import {
  resolveHumanRequestSignal,
  classifyConfiguredKeyword,
} from '../../../server/services/ai-agent/humanRequest.js';

const PROD_KEYWORDS = [
  'human', 'agent', 'operator', 'representative', 'speak to someone',
  'انسان', 'اپراتور', 'پشتیبان', 'insan', 'operatör', 'temsilci', 'yetkili',
];

const sig = (text: string) =>
  resolveHumanRequestSignal({ text, configuredKeywords: PROD_KEYWORDS });

describe('short informational questions never escalate', () => {
  const cases = [
    // fa
    'پشتیبانی دارید؟',
    'اپراتور آنلاین دارید؟',
    'کارشناس فروش دارید؟',
    'پشتیبان امروز هست؟',
    'اپراتور موجوده؟',
    // tr
    'insan desteği var mı?',
    'temsilci var mı?',
    // en
    'agent available?',
    'agent online?',
    'live agent hours?',
    'operator working today?',
  ];
  for (const text of cases) {
    it(`does not escalate: ${text}`, () => {
      const s = sig(text);
      expect(s.explicit).toBe(false);
      expect(s.confidence).toBeLessThan(0.5);
    });
  }
});

describe('bare explicit human requests still escalate', () => {
  const cases = [
    'اپراتور لطفا',
    'اپراتور',
    'یک آدم واقعی میخوام',
    'منو به اپراتور وصل کن',
    'با کارشناس صحبت کنم',
    'Canlı destek istiyorum',
    'Temsilci lütfen',
    'Connect me to an agent',
    'Agent please',
    'I want a real person',
  ];
  for (const text of cases) {
    it(`escalates: ${text}`, () => {
      const s = sig(text);
      expect(s.explicit).toBe(true);
      expect(s.confidence).toBeGreaterThanOrEqual(0.7);
    });
  }
});

describe('«می‌خوام» counts however it is written', () => {
  // With the half-space, with a space, and joined.
  const spellings = (text: string) => [text, text.replace(/\u200c/g, ' '), text.replace(/\u200c/g, '')];
  const cases = [
    'اپراتور می‌خوام',
    'یه اپراتور می‌خوام',
    'آدم واقعی می‌خوام',
    'یه انسان واقعی می‌خوام',
    'می‌خوایم با پشتیبان صحبت کنیم',
    'نمی‌خوام با ربات حرف بزنم',
    'نمی‌خواهم هوش مصنوعی جواب بدهد',
    'با ربات نمی‌خوام حرف بزنم',
  ];
  for (const text of cases.flatMap(spellings)) {
    it(`escalates: ${text}`, () => {
      expect(sig(text)).toMatchObject({ explicit: true });
      expect(sig(text).confidence).toBeGreaterThanOrEqual(0.7);
    });
  }

  it('the assist-first policy reads the same spellings as a no to the bot', () => {
    for (const text of spellings('نمی‌خوام با ربات حرف بزنم')) expect(looksLikeAiRejection(text)).toBe(true);
    expect(looksLikeAiRejection('I don’t want a bot')).toBe(true);
    expect(looksLikeAiRejection('می‌خوام ربات تلگرام رو وصل کنم')).toBe(false);
  });
});

describe('the verb and the person belong together', () => {
  const ordinary = [
    // en
    'I need a refund, someone charged me twice',
    'I need a new password, someone hacked my account',
    'I want a plan for 5 agents',
    'I need a plan with 3 operators',
    'I want a gift for a person who loves tea',
    'I need an agent account for my colleague',
    'I want to talk about pricing for 10 agents',
    'I don\'t want the bot to answer billing questions',
    'I don\'t want to lose my AI credits',
    'I don\'t want to pay for the AI plan',
    'I don\'t want to turn off the bot',
    'I don\'t want the bot to help my customers',
    'We don\'t want our customers to talk to a bot',
    'I need help from someone who used it with Shopify',
    'Can my customers talk to an agent from the widget?',
    'How do visitors chat with an operator?',
    'How can I transfer a chat to an agent in the inbox?',
    'get me a refund, someone stole my card',
    // fa
    'محصول شما از انتقال فایل پشتیبانی می‌کند؟',
    'برای انتقال دامنه پشتیبانی دارید؟',
    'از ارتباط بلوتوث پشتیبانی میکنه؟',
    'ارتباط با پشتیبانی چه ساعتی است؟',
    'درگاه پرداختتون از کارت خارجی پشتیبانی نمی‌کنه؟ وصل نمیشه',
    'چطور تلگرام رو به پنل اپراتورها وصل کنم؟',
    'می‌خوام مشتری‌ها با اپراتور صحبت کنن',
    'می‌خوام پلنی با ۳ اپراتور بخرم',
    'هدیه برای یک انسان خاص می‌خوام',
    'نمی‌خوام باتری بخرم، گارانتی دارید؟',
    'نمی‌خوام اعتبار هوش مصنوعی‌ام تموم بشه',
    'پلن هوش مصنوعی نمی‌خوام',
    'نمی‌خوام مشتری‌هام با ربات حرف بزنن',
    'نمی‌خوام ربات تلگرام رو وصل کنم',
    // tr
    'Verilerimi aktarmak istiyorum, operatör sayısı kaç?',
    'Operatör panelinde bağlantı sorunu var',
    'Temsilci paneline nasıl bağlanırım?',
    'Siteme canlı destek eklemek istiyorum',
    'Müşterilerim temsilciyle konuşabilir mi?',
  ];
  for (const text of ordinary) {
    it(`does not escalate: ${text}`, () => {
      expect(sig(text).explicit).toBe(false);
    });
  }

  const requests = [
    // en
    'I need to speak with someone from support',
    'Can I talk to a human please?',
    'please put me through to an operator',
    'I need an agent now',
    'is there someone I can talk to?',
    'get me a human',
    'I need help from a real person',
    'I need someone to talk to',
    'I don\'t want to talk to a bot',
    'I don\'t want to talk to a bot, I have a question about my plan',
    'I don\'t want answers from an AI',
    'I don\'t want a bot to answer me',
    'no more bots',
    // fa
    'امکان صحبت با اپراتور هست؟',
    'نمی‌خوام وقتم رو با ربات تلف کنم',
    'نمی‌خوام با ربات حرف بزنم، درباره‌ی پلن سوال دارم',
    'لطفا من رو وصل کنید به پشتیبانی',
    'میشه به اپراتور وصلم کنید؟',
    'وصل شدن به پشتیبان',
    'ارتباط با پشتیبانی',
    'می‌خوام با یکی از کارشناس‌هاتون صحبت کنم',
    'لطفا یک نفر با من تماس بگیرد',
    // tr
    'Bir insanla görüşmek istiyorum',
    'Temsilciyle konuşabilir miyim?',
    'CANLI DESTEK İSTİYORUM',
    'Beni operatöre aktarın',
  ];
  for (const text of requests) {
    it(`escalates: ${text}`, () => {
      expect(sig(text)).toMatchObject({ explicit: true, reason: expect.stringMatching(/^(explicit_phrase|ai_rejection)$/) });
    });
  }
});

describe('configured keyword semantics', () => {
  it('generic descriptive phrases are supporting even when long', () => {
    for (const kw of [
      'support team working hours',
      'ساعت کاری پشتیبانی ما',
      'destek ekibimiz hakkinda bilgi',
    ]) {
      expect(classifyConfiguredKeyword(kw)).toBe('supporting');
    }
  });
  it('bare generic nouns stay supporting', () => {
    for (const kw of ['پشتیبان', 'agent', 'insan', 'operator']) {
      expect(classifyConfiguredKeyword(kw)).toBe('supporting');
    }
  });
  it('real request semantics are strong', () => {
    expect(classifyConfiguredKeyword('speak to someone')).toBe('strong');
    expect(classifyConfiguredKeyword('وصل کن به اپراتور')).toBe('strong');
    expect(classifyConfiguredKeyword('connect me to an agent')).toBe('strong');
    expect(classifyConfiguredKeyword('gerçek bir insan')).toBe('strong');
    expect(classifyConfiguredKeyword('ارتباط با پشتیبانی')).toBe('strong');
  });
  it('a supporting configured phrase never authorizes a handoff', () => {
    const s = resolveHumanRequestSignal({
      text: 'ساعت کاری پشتیبانی ما چیست',
      configuredKeywords: ['ساعت کاری پشتیبانی ما'],
    });
    expect(s.explicit).toBe(false);
  });
});
