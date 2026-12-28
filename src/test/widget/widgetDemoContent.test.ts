// @vitest-environment node
/**
 * The demo widgets' draft articles and recommended configuration
 * (docs/visitor-widget/demo/, scripts/widget-demo-content.mjs) and the budget
 * report (scripts/widget-budget-report.mjs): drafts only, no price or limit
 * typed by hand, every placeholder filled from the public plans contract, a
 * configuration the server would take, and the gate's own budgets.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DEMOS, DEMO_DIR, fillArticle, fillDemos, parseArticle, plansOf } from '../../../scripts/widget-demo-content.mjs';
import { TEST_ONLY, measureBudgets, readBudgets } from '../../../scripts/widget-budget-report.mjs';
import { PUBLIC_PLAN_COLUMNS } from '../../../server/routes/plans';
import { EDITION_CHAT_WIDGET_TEMPLATES } from '../../../shared/widgetTemplates';
import { chatTemplateOptionKeys } from '../../../shared/chatTemplateCatalog';
import { cleanHomeCardsInput } from '../../../shared/widgetHomeCards';

const FIXTURE = resolve(__dirname, 'fixtures/demoPlans.json');
const answer = JSON.parse(readFileSync(FIXTURE, 'utf8'));
const plans = plansOf(answer);
const ARTICLES = ['ai-usage.md', 'integrations.md', 'setup.md', 'support.md'];
const article = (body: string, front = 'status: draft\nlocale: en\ntitle: T\ncategory: C') => `---\n${front}\n---\n\n${body}\n`;

describe('the drafts', () => {
  it('four articles per brand, each a draft in the brand\'s language', () => {
    for (const demo of DEMOS) {
      const files = readdirSync(join(DEMO_DIR, demo)).sort();
      expect(files).toEqual(ARTICLES);
      for (const file of files) {
        const { meta } = parseArticle(readFileSync(join(DEMO_DIR, demo, file), 'utf8'), file);
        expect(meta.status).toBe('draft');
        expect(meta.locale).toBe(demo.split('-')[1]);
      }
    }
  });

  it('the fixture has the shape the public route answers', () => {
    const columns = PUBLIC_PLAN_COLUMNS.split(',').map((c) => c.trim());
    for (const plan of plans) expect(Object.keys(plan).sort()).toEqual([...new Set([...columns, 'ai_credit'])].sort());
    expect(answer).toHaveProperty('signup_trial_days');
  });

  it('every placeholder is filled, in the brand\'s money, digits and plan names', () => {
    const filled = Object.fromEntries(fillDemos(plans));
    expect(Object.keys(filled)).toHaveLength(DEMOS.length * ARTICLES.length);
    for (const text of Object.values(filled)) expect(text).not.toMatch(/\{\{|undefined|NaN/);
    const en = filled['respok-en/ai-usage.md'];
    expect(en).toContain('Growth ($12.34 a month) comes with $5.67 of AI credit, which is about 890 conversations');
    expect(en).toContain('Pro ($56 a month) comes with $23, which is about 3,680 conversations');
    expect(filled['respok-en/setup.md']).toContain('3 on Free, 7 on Growth and unlimited on Pro');
    const fa = filled['webyar-fa/ai-usage.md'];
    // 12,340,000 Rial is 1,234,000 Toman.
    expect(fa).toContain('پلن رشد (ماهی ۱٬۲۳۴٬۰۰۰ تومان): ۵۶۷٬۰۰۰ تومان اعتبار، یعنی حدود ۸۹۰ گفتگو');
    expect(filled['webyar-fa/setup.md']).toContain('هزینه: رایگان');
    expect(Object.entries(filled).filter(([name]) => name.startsWith('webyar')).some(([, text]) => text.includes('$'))).toBe(false);
  });

  it.each([
    ['a price in dollars', 'It is $19 a month.', /price typed by hand: "\$1/],
    ['a price in Toman', 'ماهی ۲۵۰ هزار تومان است.', /price typed by hand/],
    ['a limit', 'You get 5,000 visitors.', /limit typed by hand: "5,000 visitors"/],
    ['a limit in Persian', 'تا ۵ اپراتور دارید.', /limit typed by hand/],
    ['a plan that is not there', '{{plan.gone.prices.USD.monthly}}', /has no value/],
    ['a field that is not there', '{{plan.pro-ai.limits.nothing}}', /has no value/],
    ['a credit a plan does not have', '{{plan.free.ai_credit.conversations}}', /has no value/],
    ['a field that is no price or limit', '{{plan.pro-ai.id}}', /has no value/],
    ['an inherited property', '{{plan.pro-ai.limits.constructor.length}}', /has no value/],
  ])('%s fails', (_name, body, message) => {
    expect(() => fillArticle(article(body), plans)).toThrow(message);
  });

  it('numbers that are neither are left alone; an article that is not a draft fails', () => {
    expect(fillArticle(article('Up to 2 minutes, 3 steps.'), plans)).toContain('Up to 2 minutes, 3 steps.');
    expect(() => fillArticle(article('x', 'status: published\nlocale: en\ntitle: T\ncategory: C'), plans)).toThrow(/not draft/);
    expect(() => fillArticle(article('x', 'status: draft\nlocale: en\ntitle: T'), plans)).toThrow(/category/);
  });
});

describe('the command', () => {
  const made: string[] = [];
  const scratch = () => { const dir = mkdtempSync(join(tmpdir(), 'widget-demo-')); made.push(dir); return dir; };
  const run = (...args: string[]) => spawnSync(process.execPath, ['scripts/widget-demo-content.mjs', ...args], { encoding: 'utf8' });
  afterEach(() => { for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true }); });

  it('writes the filled articles to the folder given; one demo when asked', () => {
    const out = scratch();
    expect(run('--plans', FIXTURE, '--out', out, '--demo', 'respok-en').status).toBe(0);
    expect(readdirSync(out)).toEqual(['respok-en']);
    expect(readdirSync(join(out, 'respok-en')).sort()).toEqual(ARTICLES);
  });

  it('a plan missing from the answer writes nothing and names every placeholder', () => {
    const out = scratch();
    const file = join(scratch(), 'plans.json');
    writeFileSync(file, JSON.stringify({ plans: plans.filter((p: { slug: string }) => p.slug !== 'startup-ai') }));
    const result = run('--plans', file, '--out', out);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('respok-en/ai-usage.md: {{plan.startup-ai.prices.USD.monthly}} has no value');
    expect(result.stderr).toContain('webyar-fa/integrations.md');
    expect(readdirSync(out)).toEqual([]);
  });

  it('never over the drafts', () => {
    const result = run('--plans', FIXTURE, '--out', DEMO_DIR);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('inside the drafts');
  });
});

describe('the recommended configuration', () => {
  const config = JSON.parse(readFileSync(join(DEMO_DIR, 'config.json'), 'utf8'));

  it('is one the server takes: a template of the edition with topics and examples, valid cards, articles that are there', () => {
    expect(Object.keys(config)).toEqual(DEMOS);
    for (const demo of DEMOS) {
      const { edition, settings } = config[demo] as { edition: 'iran' | 'international'; settings: Record<string, unknown> };
      expect(EDITION_CHAT_WIDGET_TEMPLATES[edition].offered).toContain(settings.widget_template_id);
      expect(chatTemplateOptionKeys(settings.widget_template_id as string)).toEqual(expect.arrayContaining(['topics', 'askExamples']));
      const cards = cleanHomeCardsInput(settings.home_cards, '11111111-1111-4111-8111-111111111111');
      expect(cards).toEqual({ ok: true, value: settings.home_cards });
      for (const card of settings.home_cards as Array<{ type: string; slug?: string }>) {
        if (card.type === 'article') expect(existsSync(join(DEMO_DIR, demo, `${card.slug}.md`))).toBe(true);
      }
    }
  });
});

describe('the budget report', () => {
  it('reads the gate\'s own budgets, and every one of them is measured or said not to be', async () => {
    const budgets = readBudgets();
    // The literal itself, whole: a number spot-checked on each widget.
    const gate = readFileSync(resolve(__dirname, 'templateRules.test.ts'), 'utf8').replace(/_/g, '');
    expect(gate).toContain(`loader: ${budgets.chat.loader},`);
    expect(gate).toContain(`pageLoadTotal: ${budgets.call.pageLoadTotal},`);
    const rows = await measureBudgets(budgets);
    const measured = new Set(rows.map((r: { budget: string }) => r.budget));
    const all = (['chat', 'call'] as const).flatMap((w) => Object.keys(budgets[w]).map((key) => `${w}.${key}`));
    expect([...measured, ...TEST_ONLY].sort()).toEqual(all.sort());
    for (const row of rows) expect(row.bytes, `${row.brand} ${row.files}`).toBeGreaterThan(0);
  });
});
