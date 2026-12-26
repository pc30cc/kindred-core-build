// @vitest-environment node
/** The platform's own example topics (shared/widgetStarterPresets.ts): what a save accepts, and honest without an AI or a page. */
import { describe, expect, it } from 'vitest';
import { cleanTemplateOptionsInput, topicAction, visitorTopics } from '../../../shared/chatTemplateCatalog';
import { widgetStarterPreset } from '../../../shared/widgetStarterPresets';

describe('widgetStarterPreset', () => {
  for (const [edition, locale] of [['iran', 'fa'], ['international', 'en'], ['international', 'tr']] as const) {
    it(`${edition} ${locale}: a save takes it unchanged, and it promises nothing that is not there`, () => {
      const { topics, askExamples, locale: got } = widgetStarterPreset(edition, locale);
      expect(got).toBe(locale);
      expect(cleanTemplateOptionsInput({ topics, askExamples })).toEqual({ ok: true, value: { topics, askExamples } });
      expect(topics).toHaveLength(4);
      expect(askExamples).toHaveLength(2);
      const bare = visitorTopics(topics, { aiAnswers: false, locale });
      expect(bare).toHaveLength(4);
      const conditional = topics.filter((t) => t.kind);
      expect(conditional.map(topicAction)).toEqual(['ai', 'booking']);
      // No address of a brand is written in the code: the booking link is a setting.
      expect(JSON.stringify(topics)).not.toMatch(/https?:/);
      for (const t of conditional) {
        expect(bare.map((b) => b.label)).toContain(t.fallback);
        expect(bare.map((b) => b.label)).not.toContain(t.label);
      }
    });
  }

  it('the briefs’ labels, per brand; an unknown language reads the edition’s first', () => {
    expect(widgetStarterPreset('international', 'en').topics.map((t) => t.label)).toEqual(['Plans & Pricing', 'Try AI Assistant', 'Installation Guide', 'Book a Demo']);
    expect(widgetStarterPreset('iran', 'en').topics.map((t) => t.label)).toEqual(['تعرفه‌ها', 'آزمایش دستیار هوشمند', 'راهنمای نصب', 'درخواست مشاوره']);
    expect(widgetStarterPreset('international', 'de').locale).toBe('en');
  });

  it('is a copy: a draft never changes the examples', () => {
    widgetStarterPreset('iran', 'fa').topics[0].label = 'x';
    expect(widgetStarterPreset('iran', 'fa').topics[0].label).toBe('تعرفه‌ها');
  });
});
