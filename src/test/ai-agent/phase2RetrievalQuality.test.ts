/* eslint-disable @typescript-eslint/no-explicit-any -- the database and provider test doubles are intentionally untyped. */
/**
 * Phase 2.4 / 2.5 / 2.6 / 2.7 — retrieval diversity, grounding discipline,
 * confidence quality and conflicting-source handling. Pure-module tests.
 */
import { describe, it, expect } from 'vitest';
import { diversifySources } from '../../../server/services/ai-agent/sourceDiversity.js';
import { detectSourceConflicts } from '../../../server/services/ai-agent/conflictDetection.js';
import { isReferentialFollowUp } from '../../../server/services/ai-agent/queryBuilder.js';
import { decideStrategy, computeConfidence } from '../../../server/services/ai-agent/answerStrategy.js';
import { buildSystemPrompt, buildUserPrompt } from '../../../server/services/ai-agent/prompt.js';

type Cand = { key: string; parentKey: string; score: number; text: string };
const toCand = (c: Cand) => c;

describe('2.4 — retrieval diversity and dedupe', () => {
  it('collapses near-duplicate chunks from the same page', () => {
    const body = 'the pro plan includes unlimited conversations and priority support for teams';
    const items: Cand[] = [
      { key: 'a1', parentKey: 'page:1', score: 0.9, text: body },
      { key: 'a2', parentKey: 'page:1', score: 0.88, text: `${body} .` },
      { key: 'b1', parentKey: 'page:2', score: 0.5, text: 'refund requests are processed within ten business days' },
    ];
    const out = diversifySources(items, toCand, { limit: 5 });
    expect(out.selected.map((s) => s.key)).toEqual(['a1', 'b1']);
    expect(out.debug.duplicates_removed).toBe(1);
    expect(out.debug.candidates_before).toBe(3);
    expect(out.debug.candidates_after).toBe(2);
  });

  it('prevents one source from monopolising every slot', () => {
    const items: Cand[] = [
      { key: 'a1', parentKey: 'page:1', score: 0.9, text: 'agents seats limit per workspace plan' },
      { key: 'a2', parentKey: 'page:1', score: 0.89, text: 'billing cycles monthly annual invoices taxes' },
      { key: 'a3', parentKey: 'page:1', score: 0.88, text: 'widget installation snippet script domain allowlist' },
      { key: 'b1', parentKey: 'page:2', score: 0.4, text: 'knowledge base article publishing workflow drafts' },
    ];
    const out = diversifySources(items, toCand, { limit: 3, maxPerParent: 2 });
    const parents = out.selected.map((s) => s.parentKey);
    expect(parents.filter((p) => p === 'page:1').length).toBe(2);
    expect(parents).toContain('page:2');
    expect(out.debug.capped_by_parent).toBe(1);
  });

  it('keeps multiple materially different chunks from one source when nothing else is relevant', () => {
    const items: Cand[] = [
      { key: 'a1', parentKey: 'page:1', score: 0.9, text: 'pro plan seat pricing per agent monthly' },
      { key: 'a2', parentKey: 'page:1', score: 0.8, text: 'enterprise onboarding sso saml provisioning' },
    ];
    const out = diversifySources(items, toCand, { limit: 5, maxPerParent: 2 });
    expect(out.selected).toHaveLength(2);
  });
});

describe('2.7 — conflicting source detection', () => {
  it('flags two sources stating different prices for the same plan', () => {
    const res = detectSourceConflicts(
      [
        { id: 's1', title: 'Pricing', content: 'The Pro plan costs $49 per month.' },
        { id: 's2', title: 'Pricing (old)', content: 'The Pro plan costs $59 per month.' },
      ],
      'How much is the Pro plan?',
    );
    expect(res.conflictDetected).toBe(true);
    expect(res.conflicts[0].field).toBe('price');
    expect(res.conflicts[0].sourceIds).toEqual(['s1', 's2']);
  });

  it('does not flag agreeing sources or a single source listing several plans', () => {
    expect(detectSourceConflicts([
      { id: 's1', content: 'Pro plan pricing: $49 per month.' },
      { id: 's2', content: 'Pro plan pricing is $49 per month.' },
    ], 'pro plan price').conflictDetected).toBe(false);

    expect(detectSourceConflicts([
      { id: 's1', content: 'Plan pricing: Starter $19, Pro $49, Business $99.' },
      { id: 's2', content: 'Our support team answers within one business day.' },
    ], 'pricing').conflictDetected).toBe(false);
  });

  it('flags conflicting refund windows', () => {
    const res = detectSourceConflicts([
      { id: 's1', content: 'Refunds are available within 14 days of purchase.' },
      { id: 's2', content: 'Our refund policy allows a return within 30 days.' },
    ], 'refund policy');
    expect(res.conflictDetected).toBe(true);
    expect(res.conflicts.some((c) => c.field === 'policy_days')).toBe(true);
  });

  it('does not flag prices for different plans', () => {
    expect(detectSourceConflicts([
      { id: 's1', content: 'The Starter plan costs $19 per month.' },
      { id: 's2', content: 'The Pro plan costs $49 per month.' },
    ], 'pricing').conflictDetected).toBe(false);
  });

  it('does not flag a refund window against a trial window', () => {
    expect(detectSourceConflicts([
      { id: 's1', content: 'Refunds are allowed within 14 days of purchase.' },
      { id: 's2', content: 'The free trial lasts 30 days.' },
    ], 'refund policy').conflictDetected).toBe(false);
  });

  it('scopes a detected price conflict to the plan entity', () => {
    const res = detectSourceConflicts([
      { id: 's1', content: 'Pro plan pricing: $49 per month.' },
      { id: 's2', content: 'Pro plan pricing: $59 per month.' },
    ], 'pro plan price');
    expect(res.conflictDetected).toBe(true);
    expect(res.conflicts[0].entity).toBe('pro');
  });
});

describe('2.7 — conflicting sources in Persian, in Turkish and with grouped numbers', () => {
  const conflict = (a: string, b: string, question = '') => detectSourceConflicts(
    [{ id: 's1', content: a }, { id: 's2', content: b }], question,
  ).conflicts;

  it.each([
    ['refund days', 'مهلت مرجوعی 7 روز است.', 'مهلت مرجوعی 14 روز است.', 'policy_days', 'refund', ['14', '7']],
    ['refund days in Persian digits', 'بازگشت وجه تا ۷ روز ممکن است.', 'ضمانت ۳۰ روزهٔ بازگشت وجه', 'policy_days', 'refund', ['30', '7']],
    ['a plan in Toman', 'قیمت پلن حرفه‌ای ۵۰۰٬۰۰۰ تومان در ماه است.', 'پلن حرفه ای ماهانه ۷۰۰٬۰۰۰ تومان', 'price', 'pro', ['500000', '700000']],
    ['a plan in Toman and in Rial', 'پلن تجاری ۵۰۰,۰۰۰ تومان', 'پلن تجاری ۷٬۰۰۰٬۰۰۰ ریال', 'price', 'business', ['500000', '700000']],
    ['refund days counted from the delivery', 'بازگشت کالا تا ۷ روز پس از تحویل', 'Returns are accepted within 14 days of delivery.', 'policy_days', 'refund', ['14', '7']],
    ['refund days beside delivery days', 'ارسال ۳ روزه است. بازگشت کالا تا ۷ روز ممکن است.', 'ارسال ۳ روزه است. بازگشت کالا تا ۱۴ روز ممکن است.', 'policy_days', 'refund', ['14', '7']],
    ['refund days in Turkish', 'İade süresi 14 gün.', 'İade için 30 gün', 'policy_days', 'refund', ['14', '30']],
    ['a plan in lira', 'Pro paketi aylık 1.500 TL', 'Pro paketi aylık 1.750,00 TL', 'price', 'pro', ['1500', '1750']],
    ['return windows beside the days the money takes', 'مهلت مرجوعی ۷ روز است و مبلغ ظرف ۳ روز واریز می‌شود.', 'مهلت مرجوعی ۱۴ روز است و مبلغ ظرف ۳ روز واریز می‌شود.', 'policy_days', 'refund', ['14', '7']],
    ['a list with a line for each plan', 'Plans\nPro $49\nBusiness $99', 'Plans\nPro $59\nBusiness $99', 'price', 'pro', ['49', '59']],
    ['a list with a sentence for each plan', 'Plans. Business: $99. Pro: $49.', 'Plans. Business: $89. Pro: $49.', 'price', 'business', ['89', '99']],
  ])('flags %s', (_name, a, b, field, entity, values) => {
    expect(conflict(a, b)).toEqual([{ field, entity, values, sourceIds: ['s1', 's2'] }]);
  });

  it.each([
    ['one number with and without its comma', 'Pro plan price $1,500 per year', 'Pro plan price $1500 per year'],
    ['one number in both styles of decimals', 'Pro plan: 1.500,50 TL', 'Pro plan: 1,500.50 TL'],
    ['one amount in Toman and in Rial', 'پلن حرفه‌ای ۵۰۰٬۰۰۰ تومان', 'پلن حرفه‌ای ۵٬۰۰۰٬۰۰۰ ریال'],
    ['one plan in two currencies', 'The Pro plan costs $49.', 'پلن Pro ماهانه ۲٬۹۰۰٬۰۰۰ تومان'],
    ["a month's price and a year's", 'پلن حرفه‌ای ماهانه ۵۰۰٬۰۰۰ تومان', 'پلن حرفه‌ای سالانه ۵٬۰۰۰٬۰۰۰ تومان'],
    ["a month's price and three months'", 'پلن حرفه‌ای یک‌ماهه ۵۰۰٬۰۰۰ تومان', 'پلن حرفه‌ای ۳ ماهه ۱٬۲۰۰٬۰۰۰ تومان'],
    ["three months' price and six months'", 'پلن حرفه‌ای ۳ ماهه ۱٬۲۰۰٬۰۰۰ تومان', 'پلن حرفه‌ای ۶ ماهه ۲٬۰۰۰٬۰۰۰ تومان'],
    ['two plans it does not know beside one it does',
      'پلن نقره‌ای ۳۰۰٬۰۰۰ تومان. پلن حرفه‌ای ۵۰۰٬۰۰۰ تومان.', 'پلن حرفه‌ای ۵۰۰٬۰۰۰ تومان. پلن طلایی ۹۰۰٬۰۰۰ تومان.'],
    ['everyday words that are also plan names',
      'هزینهٔ دوربین حرفه‌ای ۵٬۰۰۰٬۰۰۰ تومان است.', 'هزینهٔ آموزش حرفه‌ای ۷٬۰۰۰٬۰۰۰ تومان است.'],
    ['delivery days beside refund days', 'ارسال ۳ روزه، بازگشت کالا تا ۷ روز.', 'بازگشت کالا تا ۷ روز، ارسال به شهرستان ۵ روزه.'],
    ['delivery days beside refund days, in English', 'Ships in 3 days. Free returns within 14 days.', 'Free returns within 14 days. Delivery takes 5 days.'],
    ['delivery days beside refund days, in Turkish', 'Kargo 3 gün, iade süresi 14 gün.', 'İade süresi 14 gün, kargo 5 gün.'],
    ['calendar days and working days', 'بازگشت وجه تا ۷ روز ممکن است.', 'وجه پس از بازگشت ظرف ۳ روز کاری واریز می‌شود.'],
    ['a return window and the days the money takes', 'مهلت مرجوعی ۷ روز است.', 'بازگشت وجه حداکثر ظرف ۳ روز به حساب شما انجام می‌شود.'],
    ['a return window and a payout counted from the return', 'مهلت مرجوعی ۷ روز است.', 'حداکثر ظرف ۳ روز پس از مرجوعی، وجه شما واریز می‌شود.'],
    ['a return window and the payout of a cancelled order', 'بازگشت کالا تا ۷ روز ممکن است.', 'در صورت لغو سفارش، مبلغ ظرف ۲ روز بازگشت داده می‌شود.'],
    ['a return window and the days the money takes, in Turkish', 'İade süresi 14 gündür. Yani 14 gün.', 'İade tutarı 3 gün içinde hesabınıza yatırılır.'],
    ['a return window and a fee paid back, in Turkish', 'İade süresi 14 gün.', 'Ücret 3 gün içinde iade edilir.'],
    ['a return window and the days the money takes, in English', 'You have 30 days to return an item.', 'Your refund is paid within 5 days.'],
    ['a page with the price above the name', '۴۹۰٬۰۰۰ تومان\nپلن پایه\n۹۹۰٬۰۰۰ تومان\nپلن حرفه‌ای\n۱٬۹۹۰٬۰۰۰ تومان\nپلن تجاری', 'پلن حرفه‌ای ماهانه ۹۹۰٬۰۰۰ تومان است.'],
    ['the same on one line', '۴۹۰٬۰۰۰ تومان پلن پایه ۹۹۰٬۰۰۰ تومان پلن حرفه‌ای ۱٬۹۹۰٬۰۰۰ تومان پلن تجاری', 'پلن حرفه‌ای ماهانه ۹۹۰٬۰۰۰ تومان است.'],
  ])('does not flag %s', (_name, a, b) => {
    expect(conflict(a, b)).toEqual([]);
  });

  it('answers a return question for sure when the other source tells when the money arrives', () => {
    const d = decideStrategy({
      settings: SETTINGS, question: 'چند روز برای مرجوع کردن کالا وقت دارم؟', clarificationAttemptCount: 0, topics: [],
      sources: [
        src({ id: 's1', title: 'مرجوعی', content: 'مهلت مرجوعی ۷ روز است.' }),
        src({ id: 's2', title: 'بازگشت وجه', content: 'بازگشت وجه حداکثر ظرف ۳ روز به حساب شما انجام می‌شود.', score: 0.85 }),
      ] as never,
    });
    expect(d).toMatchObject({ decisionType: 'answer', reason: 'strong_kb_match', conflictDetected: false });
  });
});

describe('2.3 — referential follow-up detection is evidence-based', () => {
  it('treats short but self-contained questions as new topics', () => {
    expect(isReferentialFollowUp('What is API access?')).toBe(false);
    expect(isReferentialFollowUp('How do refunds work?')).toBe(false);
    expect(isReferentialFollowUp('Pricing plans?')).toBe(false);
  });

  it.each([
    'آیدی اینستاگرام شما چیست؟', 'پرداخت اینترنتی دارید؟', 'سفارش آنلاین دارید؟', 'سفارش آن‌لاین دارید؟', 'رزرو برای مهمان چقدر است؟',
    'قیمت‌ها چقدر است؟', 'والدین هم می‌توانند ثبت‌نام کنند؟', 'Yağ filtresi var mı?', 'Yaşlılar için indirim var mı?', 'Verileri nasıl silerim?',
  ])('a word that only begins with or holds a pronoun is not one: %s', (question) => {
    expect(isReferentialFollowUp(question)).toBe(false);
  });

  it.each([
    'آن چیست؟', 'آن‌ها چند تومان‌اند؟', 'این چطور؟', 'اینا چی؟', 'اینو چطور فعال کنم؟', 'قیمت اون‌ها؟', 'اونجا هم هست؟', 'همون پلن رو می‌خوام',
    'Şunu nasıl açarım?', 'Ya kurumsal?', 've iade?',
  ])('a pronoun or a continuation is one: %s', (question) => {
    expect(isReferentialFollowUp(question)).toBe(true);
  });

  it('detects genuine contextual follow-ups', () => {
    expect(isReferentialFollowUp('Does that include API access?')).toBe(true);
    expect(isReferentialFollowUp('What about 10 agents?')).toBe(true);
    expect(isReferentialFollowUp('And after 30 days?')).toBe(true);
    expect(isReferentialFollowUp('اون چطور؟')).toBe(true);
    expect(isReferentialFollowUp('Peki ya kurumsal?')).toBe(true);
    expect(isReferentialFollowUp('30 days?')).toBe(true);
  });
});

describe('2.6 — confidence quality', () => {
  const base = {
    top_score: 0, retrieval_strength: 'none' as const, source_count: 0,
    independent_source_count: 0, exact_qna_match: false, source_types: [],
    conflict_detected: false, just_answered_clarification: false,
  };

  it('is ordered: exact Q&A > weak keyword hit > no source', () => {
    const none = computeConfidence({ ...base });
    const weak = computeConfidence({
      ...base, top_score: 0.2, retrieval_strength: 'weak', source_count: 1,
      independent_source_count: 1, source_types: ['kb_article'],
    });
    const exact = computeConfidence({
      ...base, top_score: 0.9, retrieval_strength: 'exact_qna', source_count: 2,
      independent_source_count: 2, exact_qna_match: true, source_types: ['qna'],
    });
    expect(none.confidence).toBe(0);
    expect(none.band).toBe('none');
    expect(weak.confidence).toBeGreaterThan(none.confidence);
    expect(weak.band).toBe('weak');
    expect(exact.confidence).toBeGreaterThan(weak.confidence);
    expect(exact.band).toBe('strong');
  });

  it('lowers confidence when sources conflict', () => {
    const strong = {
      ...base, top_score: 0.9, retrieval_strength: 'strong' as const, source_count: 2,
      independent_source_count: 2, source_types: ['kb_article'],
    };
    const clean = computeConfidence(strong);
    const conflicted = computeConfidence({ ...strong, conflict_detected: true });
    expect(conflicted.confidence).toBeLessThan(clean.confidence);
    expect(conflicted.band).not.toBe('strong');
  });
});

const SETTINGS: any = {
  answer_only_from_kb: false,
  allow_clarifying_questions: true,
  max_clarification_attempts: 1,
  escalation_style: 'balanced',
  allow_caveated_answers: true,
  allow_safe_guidance: true,
};

const src = (over: any = {}) => ({
  kind: 'kb_article', id: 's1', title: 'Pricing', excerpt: null, content: null,
  slug: null, locale: 'en', score: 0.9, ...over,
});

describe('2.6 / 2.7 — strategy decisions reflect evidence', () => {
  it('exposes confidence band, inputs and conflict flags on every decision', () => {
    const d = decideStrategy({
      settings: SETTINGS, question: 'How much is the Pro plan?',
      sources: [], clarificationAttemptCount: 0,
    });
    expect(d.confidenceBand).toBe('none');
    expect(d.confidence).toBe(0);
    expect(d.conflictDetected).toBe(false);
    expect(d.confidenceInputs.source_count).toBe(0);
  });

  it('does not answer confidently when sources conflict on price', () => {
    const d = decideStrategy({
      settings: SETTINGS,
      question: 'How much is the Pro plan?',
      sources: [
        src({ id: 's1', content: 'The Pro plan costs $49 per month.', score: 0.95 }),
        src({ id: 's2', content: 'The Pro plan costs $59 per month.', score: 0.9 }),
      ],
      clarificationAttemptCount: 0,
    });
    expect(d.conflictDetected).toBe(true);
    expect(d.decisionType).not.toBe('answer');
    expect(d.confidenceBand).not.toBe('strong');
  });

  it('does not ask another clarification right after the visitor answered one', () => {
    const weakSources = [src({ id: 'w1', title: 'Random note', content: 'account', score: 0.12 })];
    const asking = decideStrategy({
      settings: SETTINGS, question: 'my subscription is broken',
      sources: weakSources, clarificationAttemptCount: 0,
    });
    const afterAnswer = decideStrategy({
      settings: SETTINGS, question: 'accessing the account',
      sources: weakSources, clarificationAttemptCount: 0,
      justAnsweredClarification: true,
    });
    expect(afterAnswer.decisionType).not.toBe('ask_clarifying_question');
    expect(afterAnswer.confidenceInputs.just_answered_clarification).toBe(true);
    expect(asking.confidenceInputs.just_answered_clarification).toBe(false);
  });

  it('keeps clarification attempts bounded', () => {
    const d = decideStrategy({
      settings: SETTINGS, question: 'help',
      sources: [], clarificationAttemptCount: 5,
    });
    expect(d.decisionType).not.toBe('ask_clarifying_question');
  });
});

describe('2.5 — grounding / claim discipline in prompts', () => {
  it('forbids inventing business-specific facts and links', () => {
    const sys = buildSystemPrompt(SETTINGS as any, 'en' as any);
    expect(sys).toMatch(/business-specific facts/i);
    expect(sys).toMatch(/refund/i);
    expect(sys).toMatch(/Never invent a link/i);
  });

  it('separates recent conversation context from the current visitor message', () => {
    const user = buildUserPrompt('Does that include API access?', [src()], undefined, {
      conversationContext: 'RECENT CONVERSATION:\nVisitor: How much is the Pro plan?\nAssistant: Here you go.',
    });
    expect(user).toContain('RECENT CONVERSATION:');
    expect(user).toContain('CURRENT VISITOR MESSAGE');
    expect(user.indexOf('RECENT CONVERSATION:')).toBeLessThan(user.indexOf('CURRENT VISITOR MESSAGE'));
  });

  it('warns the model when sources conflict', () => {
    const user = buildUserPrompt('price?', [src()], undefined, { conflictDetected: true });
    expect(user).toMatch(/conflicting values/i);
  });
});