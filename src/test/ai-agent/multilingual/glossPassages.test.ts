// @vitest-environment node
/**
 * Words of the knowledge's languages beside the visitor's own in the search,
 * the score and the cut (docs/visitor-widget/P2E.md §4), and texts written
 * without spaces. Without them every function is what it was.
 */
import { describe, expect, it, vi } from 'vitest';
import { cutPassage, fitPassages, keywordScore, passageScore, tokenize } from '../../../../server/services/ai-agent/passages';
import { searchTerms } from '../../../../server/services/ai-agent/knowledgeSearch';
import { createTurnWorld, WS, type TurnWorld } from './turnWorld';

const w = vi.hoisted(() => ({ world: null as unknown as TurnWorld }));
vi.mock('../../../../server/supabase', () => ({ getServiceClient: () => w.world.client }));

describe('a gloss', () => {
  const german = { message: 'Wie lange dauert der Versand nach Österreich?' };
  const text = 'Delivery to Austria takes 4 to 6 days.';
  it('is a query of its own: the best of all counts, never their mean', () => {
    const one = { ...german, glosses: ['delivery Austria days', 'ارسال اتریش'] };
    expect(keywordScore(german, text)).toBe(0);
    expect(keywordScore(one, text)).toBe(1);
    expect(passageScore(one, text)).toBe(1);
    // Appended to the question it would be a third of that.
    expect(keywordScore({ message: `${german.message} ${one.glosses[0]}` }, text)).toBeLessThan(0.4);
    // It adds nothing to a text the visitor's own words fit better.
    const own = 'Der Versand nach Österreich dauert lange.';
    expect(keywordScore(one, own)).toBe(keywordScore(german, own));
  });
  it('comes first in the forty words looked up, and the rest is as it was', () => {
    const many = Array.from({ length: 60 }, (_, i) => `wort${i}`).join(' ');
    const terms = searchTerms({ message: many, glosses: ['delivery Austria'] });
    expect(terms.slice(0, 3)).toEqual(['delivery', 'austria', 'wort0']);
    expect(terms).toHaveLength(40);
    expect(searchTerms({ message: many })).toEqual(searchTerms({ message: many, glosses: [] }));
  });
  it('draws the cut to the answer', () => {
    const long = `${'The workshop keeps its old drawings in the attic. '.repeat(160)}${text} ${'The attic is dry in winter. '.repeat(40)}`;
    expect(cutPassage(long, german, 600)).not.toContain(text);
    expect(cutPassage(long, { ...german, glosses: ['delivery Austria days'] }, 600)).toContain(text);
    expect(fitPassages([long], { ...german, glosses: ['delivery Austria days'], pairs: true })[0]).toContain(text);
  });
});

describe('Chinese, Japanese and Korean', () => {
  it('are read by pairs of characters, only when asked to', () => {
    expect(tokenize('送料は無料です SP-10482')).toEqual(['送料は無料です', '10482']);
    expect(tokenize('送料無料 E14灯泡', true)).toEqual(['e14', '送料', '料無', '無料', '灯泡']);
    expect(tokenize('배송은 며칠', true)).toEqual(['배송', '송은', '며칠']);
    expect(tokenize('Hallo Welt, یک سلام', true)).toEqual(tokenize('Hallo Welt, یک سلام'));
  });
  it('find a passage in their own language, and the cut lands on it', () => {
    const answer = 'オーストリアへの配送は四日から六日かかります。';
    const long = `${'工房では古い図面を大切に保管しています。'.repeat(300)}${answer}${'冬の屋根裏は乾いています。'.repeat(40)}`;
    const query = { message: '配送は何日かかりますか' };
    expect(keywordScore(query, answer)).toBe(0);
    expect(keywordScore({ ...query, pairs: true }, answer)).toBeGreaterThan(0.4);
    const cut = cutPassage(long, { ...query, pairs: true }, 400);
    expect(cut).toContain(answer);
    expect(cut.length).toBeLessThanOrEqual(400);
  });
});

it('the simple search finds an article by a gloss in any language, not only the answer\'s', async () => {
  const { retrieveSources } = await import('../../../../server/services/ai-agent/retrieval');
  w.world = createTurnWorld({ articles: [
    { id: 'en', slug: 'en', locale: 'en', title: 'Delivery', content: 'Delivery to Austria takes 4 to 6 days.' },
    { id: 'de', slug: 'de', locale: 'de', title: 'Versand', content: 'Wir packen jede Lampe in Papier.' },
  ] });
  const ask = (glosses?: string[]) => retrieveSources({} as never, WS, 'Wie lange dauert der Versand nach Österreich?', 'de', 5, glosses);
  expect((await ask()).map((s) => s.id)).toEqual(['de']);
  expect((await ask(['delivery Austria days']))[0].id).toBe('en');
});
