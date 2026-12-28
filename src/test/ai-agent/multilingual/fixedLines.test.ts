// @vitest-environment node
/**
 * The AI's fixed lines (docs/visitor-widget/P2E.md §7): what each picker
 * answers in the languages of today is what it answered before the lines
 * moved into one table (__golden__/fixedLines.json).
 */
import { describe, expect, it } from 'vitest';
import * as helpers from '../../../../server/services/ai-agent/engine/helpers.js';
import * as templates from '../../../../server/services/ai-agent/runtime/templates.js';
import { pickLimitHandoffMessage } from '../../../../server/services/ai-agent/limitHandoff.js';
import { assistFirstMessage } from '../../../../server/services/ai-agent/handoffPolicy.js';
import { buildIntroBody } from '../../../../server/services/ai-agent/intro.js';
import { aiFixedLine } from '../../../../server/services/ai-agent/fixedLines.js';
import { AI_FIXED_LINES, type AiFixedLineKey } from '../../../../shared/aiFixedLines';
import { VISITOR_LANGUAGE_IDS, isPackLanguage } from '../../../../shared/visitorLanguages';
import { makeSettings } from '../helpers/engineFixtures.js';

const TODAY = ['en', 'fa', 'tr', 'fa-IR', 'tr-TR', 'en-GB', 'EN', undefined, 'sv'];

const said = (l: string | undefined) => ({
  handoffAck: helpers.pickHandoffAck(l, 'x'), greeting: helpers.pickGreeting(l, 'x'), pageNotIndexed: helpers.pickPageNotIndexed(l),
  actionNotDone: helpers.pickActionNotDone(l), pageNoUrl: helpers.pickPageNoUrl(l),
  templates: (['greeting', 'handoff', 'no_answer_handoff', 'pricing_safe_guidance', 'trigger_fallback', 'off_topic_decline'] as const).map((k) => templates.pickTemplate(k, l)),
  offline: [true, false].map((contact) => templates.pickHandoffOfflineMessage(l, contact)),
  limit: pickLimitHandoffMessage(l, 'no_credits'), assist: assistFirstMessage(l as string),
  ownHandoff: templates.pickHandoffAckMessage({ handoff_message_localized: { en: 'Own EN', tr: 'Kendi' } }, l),
  intro: [buildIntroBody(makeSettings(), l), buildIntroBody(makeSettings({ agent_name: 'Mila' }), l)],
});

describe('the lines of today\'s languages', () => {
  it('are what they were, to the character', async () => {
    const all = Object.fromEntries(TODAY.map((l) => [String(l), said(l)]));
    await expect(`${JSON.stringify(all, null, 1)}\n`).toMatchFileSnapshot('./__golden__/fixedLines.json');
  });
});

describe('the lines of every other visitor language', () => {
  const packs = VISITOR_LANGUAGE_IDS.filter(isPackLanguage);
  const keys = Object.keys(AI_FIXED_LINES.en) as AiFixedLineKey[];

  it.each(packs)('%s: its own words for every line, by its id and by a browser\'s tag', (id) => {
    for (const key of keys) {
      const line = aiFixedLine(key, id);
      expect(line, key).not.toBe(AI_FIXED_LINES.en[key]);
      expect(aiFixedLine(key, `${id.toLowerCase()}`), key).toBe(line);
    }
    expect(aiFixedLine('introNamed', id)).toContain('{name}');
    expect(helpers.pickPageNotIndexed(id)).toBe(aiFixedLine('pageNotIndexed', id));
    expect(templates.pickTemplate('off_topic_decline', id)).toBe(aiFixedLine('offTopic', id));
    expect(assistFirstMessage(id)).toBe(aiFixedLine('assistFirst', id));
    expect(pickLimitHandoffMessage(id, 'no_credits')).toBe(aiFixedLine('handoffLimit', id));
  });

  it('a regional tag finds its language; Traditional Chinese and an unknown one read English', () => {
    expect(aiFixedLine('handoff', 'de-AT')).toBe(aiFixedLine('handoff', 'de'));
    expect(aiFixedLine('handoff', 'pt-PT')).toBe(aiFixedLine('handoff', 'pt-BR'));
    expect(aiFixedLine('handoff', 'zh-CN')).toBe(aiFixedLine('handoff', 'zh-Hans'));
    for (const tag of ['zh-TW', 'zh-Hant', 'sv', '', null]) expect(aiFixedLine('handoff', tag)).toBe(AI_FIXED_LINES.en.handoff);
  });

  it('"nobody is online" is recognised in all twenty, and nothing else is', () => {
    for (const id of VISITOR_LANGUAGE_IDS) {
      for (const contact of [true, false]) expect(templates.isHandoffOfflineMessage(` ${templates.pickHandoffOfflineMessage(id, contact)}\n`), id).toBe(true);
      expect(templates.isHandoffOfflineMessage(aiFixedLine('handoff', id)), id).toBe(false);
    }
  });
});
