/**
 * Fills the draft help articles of the two demo widgets
 * (docs/visitor-widget/demo/) with prices and limits read from a file of the
 * shape GET /api/plans answers. Nothing is published, sent or read from the
 * network: the filled text is written to the folder given.
 *
 *   node scripts/widget-demo-content.mjs --plans plans.json --out /tmp/demo [--demo webyar-fa]
 *
 * In an article a price or a limit is `{{plan.<slug>.<path>}}`, the path being
 * the one in the answer (`prices.USD.monthly`, `limits.max_agents`,
 * `ai_credit.conversations`, `name`). It fails, writing nothing, on one it
 * cannot fill and on a price or a limit typed by hand.
 */
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const DEMO_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../docs/visitor-widget/demo');
export const DEMOS = ['webyar-fa', 'respok-en'];
export const FRONT_MATTER = ['status', 'locale', 'title', 'category'];

const WORDS = {
  fa: { free: 'رایگان', unlimited: 'نامحدود', toman: 'تومان' },
  en: { free: 'free', unlimited: 'unlimited', toman: 'Toman' },
};
const D = '[0-9۰-۹]';
const NUMBER = `${D}[0-9۰-۹,.٬٫]*`;
/** A price: a currency's sign or name beside a number. */
const TYPED_PRICE = new RegExp(`[$€£₺]\\s*${D}|${NUMBER}\\s*(?:هزار\\s*|میلیون\\s*)?(?:تومان|ریال|دلار|یورو|[$€£₺]|USD\\b|IRR\\b|EUR\\b|TRY\\b|dollars?\\b|tomans?\\b)|(?:USD|IRR|EUR|TRY)\\s*${D}`, 'iu');
/** A plan's limit: a number of what a plan counts. */
const TYPED_LIMIT = new RegExp(`${NUMBER}\\s*(?:هزار\\s*)?(?:اپراتور|بازدیدکننده|گفتگو|مقاله|فضای کاری|operators?\\b|agents?\\b|visitors?\\b|conversations?\\b|articles?\\b|workspaces?\\b)`, 'iu');

export function parseArticle(source, name) {
  const match = /^---\n([\s\S]*?)\n---\n+([\s\S]+)$/.exec(source.replace(/\r\n/g, '\n'));
  if (!match) throw new Error(`${name}: no front matter`);
  const meta = {};
  for (const line of match[1].split('\n')) {
    const at = line.indexOf(':');
    if (at < 1) throw new Error(`${name}: "${line}" is not a front matter line`);
    meta[line.slice(0, at).trim()] = line.slice(at + 1).trim();
  }
  for (const key of FRONT_MATTER) if (!meta[key]) throw new Error(`${name}: no "${key}" in the front matter`);
  if (meta.status !== 'draft') throw new Error(`${name}: status is "${meta.status}", not draft`);
  if (!WORDS[meta.locale]) throw new Error(`${name}: no words for the language "${meta.locale}"`);
  return { meta, body: match[2] };
}

/** One value as a reader of `locale` sees it; undefined when there is nothing to show. */
function shown(plan, path, locale) {
  const words = WORDS[locale];
  if (path === 'name') return plan.localized?.[locale]?.name || plan.name;
  const value = path.split('.').reduce((at, key) => (at && Object.prototype.hasOwnProperty.call(at, key) ? at[key] : undefined), plan);
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  const number = (n, digits = 0) => new Intl.NumberFormat(locale === 'fa' ? 'fa-IR' : 'en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(n);
  const usd = (n) => `$${number(n, Number.isInteger(n) ? 0 : 2)}`;
  const toman = (rial) => `${number(Math.round(rial / 10))} ${words.toman}`;
  const [root, second] = path.split('.');
  if (root === 'prices') {
    if (value === 0) return words.free;
    // Stored in the currency's smallest unit: cents, and Rial for Iran.
    return second === 'IRR' ? toman(value) : second === 'USD' ? usd(value / 100) : undefined;
  }
  if (root === 'limits') return value === -1 ? words.unlimited : value < 0 ? undefined : number(value);
  if (path === 'ai_credit.irr') return toman(value);
  if (path === 'ai_credit.usd') return usd(value);
  if (path === 'ai_credit.conversations') return number(value);
  return undefined;
}

export function fillArticle(source, plans, name = 'article') {
  const { meta, body } = parseArticle(source, name);
  const text = `${meta.title}\n${body}`;
  const problems = [];
  const bare = text.replace(/\{\{[^}]*\}\}/g, ' ');
  for (const [pattern, what] of [[TYPED_PRICE, 'price'], [TYPED_LIMIT, 'limit']]) {
    const hit = pattern.exec(bare);
    if (hit) problems.push(`a ${what} typed by hand: "${hit[0].trim()}"`);
  }
  const fill = (part) => part.replace(/\{\{([^}]*)\}\}/g, (whole, inner) => {
    const at = /^plan\.([a-z0-9-]+)\.([A-Za-z0-9_.]+)$/.exec(inner.trim());
    const plan = at && plans.find((p) => p.slug === at[1]);
    const value = plan && shown(plan, at[2], meta.locale);
    if (value === undefined || value === null || value === '') { problems.push(`${whole} has no value`); return whole; }
    return value;
  });
  const title = fill(meta.title);
  const filled = fill(body);
  if (problems.length) throw new Error(problems.map((p) => `${name}: ${p}`).join('\n'));
  const front = Object.entries({ ...meta, title }).map(([key, value]) => `${key}: ${value}`).join('\n');
  return `---\n${front}\n---\n\n${filled}`;
}

/** Every article of the demos, filled: `[path under the demo folder, text]`. Throws with every problem at once. */
export function fillDemos(plans, demos = DEMOS, dir = DEMO_DIR) {
  const out = [];
  const problems = [];
  for (const demo of demos) {
    for (const file of readdirSync(join(dir, demo)).filter((f) => f.endsWith('.md')).sort()) {
      const name = `${demo}/${file}`;
      try { out.push([name, fillArticle(readFileSync(join(dir, name), 'utf8'), plans, name)]); } catch (err) { problems.push(err.message); }
    }
  }
  if (problems.length) throw new Error(problems.join('\n'));
  return out;
}

/** The list of a GET /api/plans answer. */
export function plansOf(answer) {
  if (!answer || !Array.isArray(answer.plans) || !answer.plans.every((p) => p && typeof p.slug === 'string')) throw new Error('not an answer of GET /api/plans: { "plans": [{ "slug", … }] }');
  return answer.plans;
}

function main(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i]?.replace(/^--/, '');
    if (!['plans', 'out', 'demo'].includes(key) || !argv[i + 1]) throw new Error('usage: --plans <file> --out <folder> [--demo webyar-fa|respok-en]');
    args[key] = argv[i + 1];
  }
  if (!args.plans || !args.out) throw new Error('usage: --plans <file> --out <folder> [--demo webyar-fa|respok-en]');
  if (args.demo && !DEMOS.includes(args.demo)) throw new Error(`no demo "${args.demo}"`);
  const out = resolve(args.out);
  if (!relative(DEMO_DIR, out).startsWith('..')) throw new Error('--out is inside the drafts: the filled text would replace them');
  const files = fillDemos(plansOf(JSON.parse(readFileSync(args.plans, 'utf8'))), args.demo ? [args.demo] : DEMOS);
  for (const [name, text] of files) {
    mkdirSync(dirname(join(out, name)), { recursive: true });
    writeFileSync(join(out, name), text);
    console.log(join(out, name));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { main(process.argv.slice(2)); } catch (err) { console.error(err.message); process.exitCode = 1; }
}
