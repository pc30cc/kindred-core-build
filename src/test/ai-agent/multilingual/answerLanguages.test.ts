// @vitest-environment node
/** The one rule of the answer languages (docs/visitor-widget/P2E.md §2): shared/aiAnswerLanguages.ts and its server reader. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  aiAnswerLanguages, aiMultilingualEffective, answerLanguagesAccess, parseAnswerLanguages, type AiAnswerLanguagesInput,
} from '../../../../shared/aiAnswerLanguages';
import { VISITOR_LANGUAGE_IDS } from '../../../../shared/visitorLanguages';

const reads = vi.hoisted(() => ({ plan: vi.fn(), snapshot: vi.fn() }));
vi.mock('../../../../server/middleware/featureGating', () => ({ checkEntitlementFromDB: reads.plan }));
vi.mock('../../../../server/services/widget/configSnapshot', () => ({ getWidgetPlatformSnapshot: reads.snapshot, editionVisitorLanguagePolicy: (platform: { enabled: string[] }) => platform }));
vi.mock('../../../../server/services/platformRegion', () => ({ getPlatformEditionOrNull: async () => 'international' }));

const TODAY = ['fa', 'en', 'tr'];
const rule = (more: Partial<AiAnswerLanguagesInput> = {}) =>
  aiAnswerLanguages({ planValue: true, switchOn: true, chosen: null, published: ['en', 'de', 'ar', 'fa'], today: TODAY, ...more });

describe('the rule', () => {
  it('off in any way, it is today\'s list itself', () => {
    for (const off of [{ planValue: false }, { planValue: 'true' }, { planValue: undefined }, { switchOn: false }, { switchOn: undefined }, { switchOn: 1 },
      { published: [] }, { published: ['en', 'tr'] }, { chosen: ['ja'] }, { chosen: [] }]) {
      expect(rule(off as Partial<AiAnswerLanguagesInput>), JSON.stringify(off)).toBe(TODAY);
    }
    expect(aiMultilingualEffective(TODAY, TODAY)).toBe(false);
  });
  it('on, it adds what is Published and chosen and takes nothing away', () => {
    expect(rule()).toEqual(['en', 'fa', 'tr', 'ar', 'de']);
    expect(rule({ chosen: ['de', 'ja'] })).toEqual(['en', 'fa', 'tr', 'de']);
    expect(rule({ today: ['sv', 'fa'], chosen: ['de'] })).toEqual(['sv', 'fa', 'de']);
    expect(aiMultilingualEffective(rule(), TODAY)).toBe(true);
  });
});

describe('a save', () => {
  it('takes all (null) or known languages once each, in the registry\'s order', () => {
    expect(parseAnswerLanguages(null)).toEqual({ ok: true, languages: null });
    expect(parseAnswerLanguages(['ur', 'de'])).toEqual({ ok: true, languages: ['de', 'ur'] });
    for (const bad of [[], undefined, 'de', ['de', 'de'], ['de-AT'], ['sv'], [null], [...VISITOR_LANGUAGE_IDS, 'de']]) expect(parseAnswerLanguages(bad), JSON.stringify(bad)).toEqual({ ok: false });
  });
  it('is for the owner and admins; hidden when there is nothing to choose, unless it is on', () => {
    const row = (id: string) => ({ id, name: id, english: id, dir: 'ltr' as const });
    const view = { available: true, enabled: false, always: TODAY, published: [row('en'), row('de')] };
    expect(['owner', 'admin', 'agent', null].map((role) => answerLanguagesAccess({ view, role }))).toEqual(['edit', 'edit', 'view', 'view']);
    expect(answerLanguagesAccess({ view, role: null, isPlatformAdmin: true })).toBe('edit');
    expect(answerLanguagesAccess({ view: { ...view, available: false }, role: 'owner' })).toBe('locked');
    expect(answerLanguagesAccess({ view: { ...view, published: [row('en')] }, role: 'owner' })).toBe('hidden');
    expect(answerLanguagesAccess({ view: { ...view, published: [], enabled: true }, role: 'owner' })).toBe('edit');
  });
});

describe('the server\'s reader', () => {
  const settings = (more = {}) => ({ multilingual_answers: true, answer_languages: null, ...more }) as never;
  const read = async (s: never) => (await import('../../../../server/services/ai-agent/answerLanguages')).resolveAnswerLanguages({} as never, 'ws', s, TODAY);
  beforeEach(() => {
    reads.plan.mockReset().mockResolvedValue({ allowed: true });
    reads.snapshot.mockReset().mockResolvedValue({ enabled: ['de', 'sv'], fallback: null });
  });
  it('reads nothing while the switch is off, and nothing about languages when the plan says no', async () => {
    expect(await read(settings({ multilingual_answers: false }))).toEqual({ languages: TODAY, effective: false });
    expect(await read(settings({ multilingual_answers: undefined }))).toEqual({ languages: TODAY, effective: false });
    expect(reads.plan).not.toHaveBeenCalled();
    reads.plan.mockResolvedValue({ allowed: false });
    expect(await read(settings())).toEqual({ languages: TODAY, effective: false });
    expect(reads.snapshot).not.toHaveBeenCalled();
  });
  it('on, it is the Published languages this build has; an unreadable plan or list is off', async () => {
    expect(await read(settings())).toEqual({ languages: ['en', 'fa', 'tr', 'de'], effective: true });
    reads.snapshot.mockRejectedValue(new Error('down'));
    expect(await read(settings())).toEqual({ languages: TODAY, effective: false });
    reads.plan.mockRejectedValue(new Error('down'));
    expect(await read(settings())).toEqual({ languages: TODAY, effective: false });
  });
});
