/**
 * What makes a keyword a hit of an AI agent topic
 * (server/services/ai-agent/topics/detector.ts), with the default topics an
 * owner adds in one click: a keyword is a word of the message with its
 * endings, counted once, whatever the case it is written in; and the
 * Off-topic topic, which one hit is enough for, never takes a shop's own
 * question.
 */
import { describe, expect, it } from 'vitest';
import { detectTopics } from '../../../server/services/ai-agent/topics/detector.js';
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
    expect(slugs('do you have a plan for sunday?')).toEqual([]);
    const pricing = record({ slug: 'pricing', keywords: ['plan', 'Plan', 'plan '], confidence_threshold: 0.3 });
    const [one] = detectTopics('a plan', [pricing]).detectedTopics;
    expect(one.matchedKeywords).toEqual(['plan']);
    expect(one.confidence).toBeCloseTo(0.33, 2);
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
