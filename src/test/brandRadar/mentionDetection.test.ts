/**
 * Whom an AI answer (or a search query) names
 * (server/services/brandRadar/mentionDetection.ts): a whole name, in Persian
 * as in English, however its letters and spaces are typed.
 */
import { describe, expect, it, vi } from 'vitest';
import { computeMentionPosition, mentionedCompetitors, textMentionsName } from '../../../server/services/brandRadar/mentionDetection';

const gsc = vi.hoisted(() => ({ queries: [] as string[] }));
vi.mock('../../../server/services/seo/gsc/index.js', () => ({
  listProperties: async () => [{ id: 'p1', isPrimary: true, siteUrl: 'https://shop.test/' }],
  querySearchAnalytics: async () => ({ rows: gsc.queries.map((q) => ({ keys: [q], clicks: 1, impressions: 10, ctr: 0.1, position: 2 })) }),
}));

const ZWNJ = '\u200c';

describe('a Persian name', () => {
  it('inside another word, or in a compound with it, is not that name', () => {
    const answer = `برای سفارش غذا اسنپ${ZWNJ}فود را پیشنهاد می${ZWNJ}کنم.`;
    expect(textMentionsName(answer, 'اسنپ')).toBe(false);
    expect(computeMentionPosition(answer, 'اسنپ', [`اسنپ${ZWNJ}فود`])).toBeNull();
    expect(mentionedCompetitors(answer, [`اسنپ${ZWNJ}فود`, 'تپسی'])).toEqual([`اسنپ${ZWNJ}فود`]);
    expect(textMentionsName('خرید اینترنتی', 'نت')).toBe(false);
  });

  it('is found beside punctuation, a stray half space, and with the ی that joins the next word', () => {
    for (const text of ['«اسنپ»، تپسی', 'از اسنپ.', `اسنپ${ZWNJ} خوب است`, 'اسنپ', 'اسنپِ ایران']) {
      expect([text, textMentionsName(text, 'اسنپ')]).toEqual([text, true]);
    }
    expect(textMentionsName(`فروشگاه دیجی${ZWNJ}کالای ایران`, 'دیجی کالا')).toBe(true);
    expect(textMentionsName('کالایی خوب', 'کالا')).toBe(false);
    expect(textMentionsName(`کافه${ZWNJ}ی ما`, 'کافه')).toBe(true);
    expect(textMentionsName('ماهی تازه', 'ماه')).toBe(false);
  });

  it('is found in its plural, not in a longer word that begins like one', () => {
    for (const ending of ['ها', 'های', 'هایی']) expect([ending, textMentionsName(`قیمت آیفون${ZWNJ}${ending} نو`, 'آیفون')]).toEqual([ending, true]);
    expect(textMentionsName(`اسنپ${ZWNJ}هاب`, 'اسنپ')).toBe(false);
  });

  it('is the same in the Arabic letters, and with a space, a half space or none inside', () => {
    for (const text of ['ديجي كالا', `دیجی${ZWNJ}کالا`, 'دیجیکالا', 'دیجی کالا']) {
      expect([text, textMentionsName(`از ${text} بخرید`, 'دیجی کالا')]).toEqual([text, true]);
    }
    expect(textMentionsName('از دیجی کالا بخرید', `ديجي${ZWNJ}كالا`)).toBe(true);
  });
});

describe('a Latin name', () => {
  it('is a whole word, whatever the case', () => {
    expect(textMentionsName('Try LOOP, or Hoop.', 'loop')).toBe(true);
    expect(textMentionsName('Cloopik and Loops', 'loop')).toBe(false);
    expect(textMentionsName('Use Acme  Corp today', 'acme corp')).toBe(true);
  });

  it('in a Persian sentence is found with what is joined to it', () => {
    expect(textMentionsName(`گوشی${ZWNJ}های Samsung${ZWNJ}ها`, 'Samsung')).toBe(true);
    expect(textMentionsName('Samsungهای جدید', 'Samsung')).toBe(true);
  });

  it('with accents or Turkish letters is a whole word too', () => {
    expect(textMentionsName('Der Müllermeister kommt', 'Müller')).toBe(false);
    expect(textMentionsName('Bei MÜLLER kaufen', 'Müller')).toBe(true);
    expect(textMentionsName('Ödeme için iyzico\'yu öneririm', 'İyzico')).toBe(true);
    expect(textMentionsName('IŞIK ve ışık', 'Işık')).toBe(true);
  });

  it('that ends with a symbol needs no word end there', () => {
    expect(textMentionsName('Learn C++11 first', 'C++')).toBe(true);
    expect(textMentionsName('Yahoo!Japan', 'Yahoo!')).toBe(true);
    expect(textMentionsName('ABC++', 'C++')).toBe(false);
  });
});

it('a name in a script without spaces between words is found inside a sentence', () => {
  expect(textMentionsName('我推荐小米手机', '小米')).toBe(true);
  expect(textMentionsName('삼성은 좋다', '삼성')).toBe(true);
});

it('the search demand counts the queries that name the brand, by the same rule', async () => {
  const { getSearchDemand } = await import('../../../server/services/brandRadar/searchDemandService.js');
  gsc.queries = ['اسنپ', 'دانلود اسنپ', `اسنپ${ZWNJ}فود`, 'snapp.ir', 'snappfood', 'ديجي كالا'];
  const { rows } = await getSearchDemand({} as never, { workspaceId: 'w', brandName: 'اسنپ', competitorNames: ['snapp', 'دیجی‌کالا'], startDate: '2026-12-01', endDate: '2026-12-02' });
  expect(rows.map((r) => [r.term, r.matchedQueries])).toEqual([['اسنپ', 2], ['snapp', 1], ['دیجی‌کالا', 1]]);
});
