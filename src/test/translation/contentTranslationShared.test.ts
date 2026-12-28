/** The workspace's own texts in several languages: kinds, states and limits (shared/contentTranslation.ts). */
import { describe, expect, it } from 'vitest';
import {
  CONTENT_FIELD, CONTENT_ITEM_ID, CONTENT_KINDS, CONTENT_TRANSLATION_FAILURES,
  contentFallsBackWhenOutdated, contentKindInfo, contentLabelItemId, contentNeedsTranslation, contentOptionField,
  contentTranslationMax, contentTranslationPlanAllows, contentTranslationStatus, renamedLabels,
  type ContentTranslationHalves,
} from '../../../shared/contentTranslation';
import { TRANSLATION_FAILURES } from '../../../shared/messageTranslation';
import { getCapability } from '../../../server/services/billing/capabilityRegistry';

const NOW = 'a'.repeat(64);
const OLD = 'b'.repeat(64);
const row = (over: Partial<ContentTranslationHalves>): ContentTranslationHalves => ({
  draft_text: null, draft_state: null, draft_source_hash: null, published_text: null, published_source_hash: null, ...over,
});
const draft = (state: 'generated' | 'reviewed', hash = NOW) => ({ draft_text: 'x', draft_state: state, draft_source_hash: hash });
const live = (hash = NOW) => ({ published_text: 'y', published_source_hash: hash });

describe('contentTranslationStatus', () => {
  const status = (r: ContentTranslationHalves | null, over = {}) => contentTranslationStatus({ row: r, sourceHash: NOW, language: 'de', sourceLanguage: 'en', ...over });
  it.each([
    ['missing', null],
    ['missing', row({})],
    ['draft_generated', row(draft('generated'))],
    ['draft_reviewed', row(draft('reviewed'))],
    ['published', row(live())],
    ['outdated', row(live(OLD))],
    ['outdated', row(draft('reviewed', OLD))],
    // A new draft of the text as it is now is what waits, whatever is live.
    ['draft_generated', row({ ...draft('generated'), ...live(OLD) })],
    ['draft_reviewed', row({ ...draft('reviewed'), ...live() })],
    // The original is back to what was published: the draft of the text in between is no reason to call it outdated.
    ['published', row({ ...draft('generated', OLD), ...live() })],
  ] as const)('%s', (expected, r) => expect(status(r)).toBe(expected));

  it('the text\'s own language is no missing translation, and words of its own screen come first', () => {
    expect(status(null, { language: 'en' })).toBe('original');
    expect(status(null, { language: 'en', sourceLanguage: null })).toBe('missing');
    expect(status(row(live()), { language: 'en' })).toBe('published');
    expect(status(row(live()), { own: true })).toBe('own');
  });

  it('the AI takes by itself only what is missing or outdated', () => {
    expect((['own', 'original', 'missing', 'outdated', 'draft_generated', 'draft_reviewed', 'published'] as const).filter(contentNeedsTranslation)).toEqual(['missing', 'outdated']);
  });
});

describe('the kinds', () => {
  it('have ids the table takes, each once, and plan keys that exist', () => {
    expect(new Set(CONTENT_KINDS.map((k) => k.id)).size).toBe(CONTENT_KINDS.length);
    for (const { id } of CONTENT_KINDS) {
      const kind = contentKindInfo(id)!;
      expect(id).toMatch(/^[a-z][a-z0-9_]{0,39}$/);
      if (kind.planKey) expect(getCapability(kind.planKey), id).toMatchObject({ type: 'feature' });
    }
    expect(contentKindInfo('nope')).toBeNull();
    expect(contentKindInfo(undefined)).toBeNull();
  });

  it('the consent sentence gives way to its original, every other text of today stays', () => {
    expect(contentFallsBackWhenOutdated('call_text', 'consent_required')).toBe(true);
    expect(contentFallsBackWhenOutdated('call_text', 'talk_now')).toBe(false);
    expect(contentFallsBackWhenOutdated('widget_text', 'welcome')).toBe(false);
  });

  it('a label names its item, and an edited one is recognised', () => {
    expect(contentLabelItemId(NOW)).toBe(`t${'a'.repeat(16)}`);
    expect(contentLabelItemId(NOW)).toMatch(CONTENT_ITEM_ID);
    expect(contentOptionField(NOW)).toMatch(CONTENT_FIELD);
    expect(renamedLabels(['Prices', 'Help'], ['Pricing', 'Help'])).toEqual([['Prices', 'Pricing']]);
    // Moved, added, removed, swapped or emptied: no edit.
    expect(renamedLabels(['Prices', 'Help'], ['Help', 'Prices'])).toEqual([]);
    expect(renamedLabels(['Prices'], ['Pricing', 'Help'])).toEqual([]);
    expect(renamedLabels(['Prices', 'Help'], ['Help', 'Contact'])).toEqual([]);
    expect(renamedLabels(['Prices'], [''])).toEqual([]);
  });
});

describe('limits', () => {
  it('a label has to fit where it was, a text may grow, an article has the table\'s end', () => {
    expect(contentTranslationMax('label', 24)).toBe(24);
    expect(contentTranslationMax('text', 2000)).toBe(3000);
    expect(contentTranslationMax('html', 500_000)).toBe(600_000);
  });
  it('only an explicit true is a plan with it, and every failure of the model has a place here', () => {
    expect([true, 'true', 1, null, undefined].map(contentTranslationPlanAllows)).toEqual([true, false, false, false, false]);
    expect(CONTENT_TRANSLATION_FAILURES).toEqual(expect.arrayContaining([...TRANSLATION_FAILURES]));
  });
});
