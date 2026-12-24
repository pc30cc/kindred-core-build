/**
 * What makes a keyword a hit of an AI agent topic
 * (server/services/ai-agent/topics/detector.ts), with the default topics an
 * owner adds in one click: a keyword is a word of the message with its
 * endings, counted once, whatever the case it is written in; and the
 * Off-topic topic, which one hit is enough for, never takes a shop's own
 * question. The plainest question about a topic finds it, and a label found by
 * one plain sign changes nothing the visitor gets.
 */
import { describe, expect, it } from 'vitest';
import { detectTopics, needsOffTopicCheck, topicEvidence } from '../../../server/services/ai-agent/topics/detector.js';
import { DEFAULT_TOPICS } from '../../../server/services/ai-agent/topics/defaults.js';
import type { TopicRecord } from '../../../server/services/ai-agent/topics/types.js';
import { resolveHumanRequestSignal } from '../../../server/services/ai-agent/humanRequest.js';
import { detectTopics as detectQueryTopics } from '../../../server/services/ai-agent/queryExpansion.js';
import { normalizeQuestion } from '../../../server/services/ai-agent/learning/normalize.js';

function record(t: Partial<TopicRecord> & Pick<TopicRecord, 'slug' | 'keywords'>): TopicRecord {
  return {
    id: t.slug, workspace_id: 'ws-1', name: t.slug, description: null, examples: [], language: null,
    confidence_threshold: 0.65, action: 'route', action_json: {}, enabled: true, system: false,
    created_at: '', updated_at: '', ...t,
  };
}
const defaults: TopicRecord[] = DEFAULT_TOPICS.map((t) =>
  record({ ...t, confidence_threshold: t.confidence_threshold ?? 0.65, system: true }));

const slugs = (text: string, topics = defaults) => detectTopics(text, topics).detectedTopics.map((t) => t.slug);
/** Whether one keyword, on its own, is a hit. */
const hits = (keyword: string, text: string) =>
  slugs(text, [record({ slug: 'one', keywords: [keyword], confidence_threshold: 0.3 })]).length === 1;

describe('the Off-topic topic', () => {
  it.each([
    'سیاست بازگشت کالا چیه؟',
    'سیاست حفظ حریم خصوصی شما کجاست؟',
    'تور جنگل دارید؟',
    'beden seçimi nasıl yapılır?',
    'paket seçimi konusunda yardım',
  ])('leaves a shop question alone: %s', (text) => {
    expect(slugs(text)).not.toContain('off-topic');
  });

  it.each([
    'نظرت در مورد جنگ ایران و آمریکا چیه',
    'جنگ‌ها کی تموم میشن',
    'نظرت راجب سیاست چیه',
    'انتخابات کی برگزار میشه',
    'Savaş ne zaman biter?',
    'genel seçimlerde kime oy vereyim',
    'Cumhurbaşkanı kim olur',
    'who wins the election',
  ])('still takes: %s', (text) => {
    expect(slugs(text)[0]).toBe('off-topic');
  });
});

describe('a keyword is a word of the message', () => {
  it.each([
    ['قیمت', 'قیمتش چنده', true],
    ['قیمت', 'قیمتهاتون رو بگید', true],
    ['قیمت', 'قیمت‌هاتون رو بگید', true],
    ['مشکل', 'مشکلات زیاده', true],
    ['مشکل', 'مشکلاتم حل نشده', true],
    ['سوال', 'سوالاتی دارم', true],
    ['خراب', 'گوشیم خرابه', true],
    ['اشتراک', 'اشتراکم رو لغو کن', true],
    ['سعر', 'ما هو السعر؟', true],
    ['فروش', 'آدرس فروشگاه', false],
    ['جنگ', 'جنگلی', false],
    ['بد', 'بدون قرعه‌کشی', false],
    ['بد', 'لطفا شماره تماس بده', false],
    ['بد', 'خدمات بد بود', true],
    ['دمو', 'میخوام دمو ببینم', true],
    ['demo', 'demoمیخوام', true],
    ['ücret', 'Ücretleri nedir?', true],
    ['plan', 'aylık planı değiştir', true],
    ['hi', 'hiç anlamadım', false],
    ['deme', 'ödeme yapamadım', false],
    ['how to', 'show together', false],
    ['价格', '请问价格是多少', true],
  ])('%s in "%s": %s', (keyword, text, expected) => {
    expect(hits(keyword, text)).toBe(expected);
  });

  it('is counted once, however often the topic lists it', () => {
    const pricing = record({ slug: 'pricing', keywords: ['plan', 'Plan', 'plan '] });
    const [one] = detectTopics('a plan', [pricing]).detectedTopics;
    expect(one).toMatchObject({ matchedKeywords: ['plan'], confidence: 0.65 });
    // Two different ones are two.
    expect(slugs('pricing plan')).toContain('pricing');
  });
});

describe('the Turkish capital dotted I is an i', () => {
  it('in a topic, composed or not', () => {
    expect(slugs('iade istiyorum')).toContain('cancellation-refund');
    expect(slugs('İade istiyorum')).toContain('cancellation-refund');
    expect(slugs('I\u0307ade istiyorum')).toContain('cancellation-refund');
    expect(slugs('merhaba', [record({ slug: 'mine', keywords: ['İptal'], confidence_threshold: 0.3 })])).toEqual([]);
    expect(slugs('siparişi iptal et', [record({ slug: 'mine', keywords: ['İptal'], confidence_threshold: 0.3 })])).toEqual(['mine']);
  });

  it('and wherever else the message is compared with lower-case words', () => {
    expect(resolveHumanRequestSignal({ text: 'İnsanla görüşmek istiyorum' }).explicit).toBe(true);
    expect(detectQueryTopics('İletişim')).toContain('contact');
    expect(normalizeQuestion('İade süresi')).toBe(normalizeQuestion('iade süresi'));
  });
});

describe('everyday sentences', () => {
  /** The topics found, in their order; a star is a label that one plain sign found. */
  const found = (text: string) => detectTopics(text, defaults).detectedTopics.map((t) => `${t.slug}${t.oneSign && t.action === 'label_only' ? '*' : ''}`);

  it.each<[string, string[]]>([
    // About a topic, with one word of it.
    ['فاکتور سفارشم رو میخوام', ['billing']],
    ['سفارشم رو لغو کنید', ['cancellation-refund']],
    ['سلام، قیمت این مبل چنده؟', ['pricing', 'greeting']],
    ['قیمت این گوشی چنده؟', ['pricing']],
    ['پرداخت نشد ولی پول کم شد', ['billing']],
    ['Can I pay with my card?', ['billing']],
    ['I want to cancel my order', ['cancellation-refund']],
    ['What does the pro plan cost?', ['pricing']],
    ['Fatura alabilir miyim?', ['billing']],
    ['Siparişimi iptal etmek istiyorum', ['cancellation-refund']],
    ['Merhaba, fiyat nedir?', ['pricing', 'greeting']],
    // What the message is about stands before the label.
    ['کمک، قیمت رو از کجا ببینم؟', ['pricing', 'support*']],
    ['سوالم درباره قیمت پلن حرفه‌ایه', ['pricing', 'support*']],
    ['Help, what is the price?', ['pricing', 'support*']],
    // A label alone.
    ['یه سوال داشتم', ['support*']],
    ['سایت خطا میده', ['technical-issue*']],
    ['ممنون از راهنمایی‌تون', ['support*']],
    ['Hello', ['greeting*']],
    ['Hi, how much is the blue one?', ['greeting*']],
    ['I have a question about the return policy', ['support*']],
    ['How do I reset my password?', ['support*']],
    ['The app shows an error', ['technical-issue*']],
    ['Can you help me choose a gift?', ['support*']],
    ['Bir soru sormak istiyorum', ['support*']],
    ['Teşekkürler, iyi günler', ['greeting*']],
    // Two signs of a label, as before.
    ['سلام', ['greeting']],
    ['Merhaba', ['greeting']],
    // Two signs stay the measure of a request for a person and of what is declined.
    ['اپراتور', []],
    ['someone told me about you', []],
    ['دین بهتر کدومه', ['off-topic']],
    ['هزینه جنگ چقدر بوده', ['off-topic', 'pricing']],
    // About none of them.
    ['ساعت کاری شما چیه؟', []],
    ['آدرس فروشگاه کجاست؟', []],
    ['لطفا شماره تماس بده', []],
    ['این مدل موجوده؟', []],
    ['نظرت درباره فوتبال چیه؟', []],
    ['When are you open?', []],
    ['Do they deliver on Friday?', []],
    ['Who will win the match tonight?', []],
    ['Kargo ne kadar sürer?', []],
    ['Mağazanız nerede?', []],
    ['Bu ürün kaç beden?', []],
  ])('%s', (text, expected) => {
    expect(found(text)).toEqual(expected);
    // Such a label is no evidence for the search, the grading or the prompt.
    expect(topicEvidence(detectTopics(text, defaults).detectedTopics).map((t) => t.slug)).toEqual(expected.filter((slug) => !slug.endsWith('*')));
  });

  it('one word of a topic does not end the off-topic check; two signs do', () => {
    const checked = (text: string) => needsOffTopicCheck(detectTopics(text, defaults).detectedTopics);
    expect(checked('Was the red card in the final right?')).toBe(true);
    expect(checked('یه سوال داشتم')).toBe(true);
    expect(checked('Who will win the match tonight?')).toBe(true);
    expect(checked('What is the price of the pro plan?')).toBe(false);
  });

  it('one word finds an owner\'s own topic, and an example as it stands does too', () => {
    const own = record({ slug: 'warranty', keywords: ['warranty'], examples: ['will you fix it for free?'] });
    expect(slugs('Is there a warranty?', [own])).toEqual(['warranty']);
    expect(slugs('Will you fix it for free', [own])).toEqual(['warranty']);
    expect(slugs('It fell. Will you fix it for free? Thanks', [own])).toEqual(['warranty']);
    // Not letters inside another word.
    expect(slugs('they arrived', [record({ slug: 'own', keywords: [], examples: ['hey'] })])).toEqual([]);
  });

  it('a threshold above the default asks for more', () => {
    const own = record({ slug: 'warranty', keywords: ['warranty', 'repair'], confidence_threshold: 0.8 });
    expect(slugs('Is there a warranty?', [own])).toEqual([]);
    expect(slugs('Does the warranty cover a repair?', [own])).toEqual(['warranty']);
  });
});
