/**
 * What each budgeted file of the chat and the call widget weighs in each
 * brand's build, and how much room is left:
 *
 *   node scripts/widget-budget-report.mjs
 *
 * The budgets are read out of src/test/widget/templateRules.test.ts (the gate
 * itself, never a copy), and a file is measured as that test measures it:
 * transformed as the build ships it, gzip level 5. It exits 1 when a file is
 * over. What only a whole build can say (the call loader with its names in
 * it, and the page-load total it is part of) is named at the end; the test
 * measures both.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';
import { buildSync } from 'esbuild';
import { transformWidgetAsset } from './build/widgetBrand.mjs';
import { chatLanguageFiles } from './build/widgetLocales.mjs';
import { callRuntimeFiles, runtimeForLocale } from './build/runtimeLocales.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CHAT = 'public/widget';
const CALL = 'public/call-widget';
const BRANDS = [['iran', 'iran'], ['respok', 'international']];
/** Measured by the test alone. */
export const TEST_ONLY = ['call.loader', 'call.pageLoadTotal'];

/** The BUDGETS literal of the test. */
export function readBudgets() {
  const source = readFileSync(resolve(ROOT, 'src/test/widget/templateRules.test.ts'), 'utf8');
  const match = /export const BUDGETS = (\{[\s\S]*?\n\}) as const;/.exec(source);
  if (!match) throw new Error('templateRules.test.ts has no BUDGETS literal');
  return new Function(`return ${match[1]};`)();
}

async function loadTemplates() {
  const { outputFiles } = buildSync({ entryPoints: [resolve(ROOT, 'shared/widgetTemplates.ts')], bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'error' });
  return import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
}

/** `{ brand, budget, files, bytes, max }` for everything that can be measured alone. */
export async function measureBudgets(budgets = readBudgets()) {
  const shared = await loadTemplates();
  const generated = new Map(callRuntimeFiles(readFileSync(resolve(ROOT, CALL, 'runtime.js'), 'utf8')));
  const all = chatLanguageFiles(ROOT);
  const own = (name) => name.startsWith('runtime-i18n-');
  const languages = new Map(all.filter(([name]) => own(name)));
  // Core as its languages ship it: the built-in ones, and the largest of the packs' (the test measures every one).
  const source = readFileSync(resolve(ROOT, CHAT, 'runtime.js'), 'utf8');
  const packed = (name) => gzipSync(languages.get(name.replace('runtime-', 'runtime-i18n-')), { level: 5 }).length;
  const cores = new Map([...['fa', 'en', 'tr'].map((id) => [`runtime-${id}.js`, runtimeForLocale(source, id)]), ...all.filter(([name]) => !own(name)).sort((a, b) => packed(b[0]) - packed(a[0])).slice(0, 1)]);
  const rows = [];
  for (const [brand, edition] of BRANDS) {
    const gzip = (dir, name) => {
      const made = dir === CALL ? generated.get(name) : languages.get(name) ?? cores.get(name);
      const bytes = made === undefined ? readFileSync(resolve(ROOT, dir, name)) : Buffer.from(made, 'utf8');
      // A chat language is branded as the runtime it is cut from.
      return gzipSync(Buffer.from(transformWidgetAsset(dir === CHAT && made !== undefined ? 'runtime.js' : name, bytes, brand), 'utf8'), { level: 5 }).length;
    };
    const add = (budget, dir, names, label = names.join(' + ')) => {
      const [widget, key] = budget.split('.');
      const max = budgets[widget][key];
      if (typeof max !== 'number') throw new Error(`no budget ${budget} in templateRules.test.ts`);
      if (rows.some((r) => r.brand === brand && r.budget === budget && r.files === label)) return;
      rows.push({ brand, budget, files: label, bytes: names.reduce((sum, name) => sum + gzip(dir, name), 0), max });
    };
    for (const [key, name] of [
      ['loader', 'loader.js'], ['ext', 'runtime-ext.js'], ['late', 'runtime-late.js'], ['fab', 'runtime-fab.css'],
      ['home', 'runtime-home.js'], ['homeCss', 'runtime-home.css'], ['queue', 'runtime-queue.js'], ['emoji', 'runtime-emoji.js'],
      ['calls', 'runtime-calls.js'], ['callsCss', 'runtime-calls.css'], ['share', 'runtime-share.js'], ['shareCss', 'runtime-share.css'],
      ['lang', 'runtime-lang.js'], ['langCss', 'runtime-lang.css'],
      ['form', 'runtime-form.js'], ['formCss', 'runtime-form.css'],
      ['flow', 'runtime-flow.js'], ['flowCss', 'runtime-flow.css'],
      ['shop', 'runtime-shop.js'], ['shopCss', 'runtime-shop.css'],
      ['ticket', 'runtime-ticket.js'], ['ticketCss', 'runtime-ticket.css'],
      ['menu', 'runtime-menu.js'], ['menuCss', 'runtime-menu.css'],
      ['window', 'runtime-window.js'], ['print', 'runtime-print.js'], ['printCss', 'runtime-print.css'],
      ['partForms', 'runtime-part-forms.js'], ['partFlows', 'runtime-part-flows.js'], ['partTickets', 'runtime-part-tickets.js'], ['partShop', 'runtime-part-shop.js'],
      ['partControls', 'runtime-part-controls.js'], ['partLang', 'runtime-part-lang.js'], ['partHome', 'runtime-part-home.js'], ['partCalls', 'runtime-part-calls.js'],
    ]) add(`chat.${key}`, CHAT, [name]);
    for (const name of cores.keys()) add('chat.core', CHAT, [name]);
    for (const name of languages.keys()) add('chat.languagePack', CHAT, [name]);
    for (const id of shared.EDITION_CHAT_WIDGET_TEMPLATES[edition].offered) {
      const t = shared.CHAT_WIDGET_TEMPLATES[id];
      add('chat.renderer', CHAT, [t.script]);
      add('chat.stylesheet', CHAT, [t.style]);
      if (t.skin) add('chat.skin', CHAT, [t.skin]);
      if (t.fonts) add('chat.fontsStylesheet', CHAT, [t.fonts]);
      add('chat.templateTotal', CHAT, [t.script, t.style, t.skin, t.fonts].filter(Boolean), `first open of ${id}`);
      if (t.extras) add('chat.extras', CHAT, [t.extras]);
    }
    const largest = [...generated.keys()].filter((n) => n.startsWith('runtime-i18n-')).sort((a, b) => gzip(CALL, b) - gzip(CALL, a))[0];
    add('call.engine', CALL, ['runtime-core.js', largest]);
    add('call.engine', CALL, ['runtime.js']);
    add('call.runtimeCss', CALL, ['runtime.css']);
    add('call.content', CALL, ['runtime-i18n-content.js']);
    for (const id of shared.EDITION_CALL_WIDGET_TEMPLATES[edition].offered) {
      const t = shared.CALL_WIDGET_TEMPLATES[id];
      add('call.presentation', CALL, [t.script]);
      add('call.stylesheet', CALL, [t.style]);
      add('call.panel', CALL, [t.panel.script]);
      add('call.panelCss', CALL, [t.panel.style]);
      add('call.firstOpenTotal', CALL, [t.panel.script, t.panel.style], `first open of ${id}`);
    }
  }
  return rows;
}

export function formatReport(rows) {
  const n = (v) => v.toLocaleString('en-US').padStart(8);
  const lines = [];
  for (const [brand] of BRANDS) {
    const own = rows.filter((r) => r.brand === brand);
    const [a, b] = ['budget', 'files'].map((key) => Math.max(...own.map((r) => r[key].length)));
    lines.push(brand, `  ${'budget'.padEnd(a)}  ${'file'.padEnd(b)}     bytes       max      room`);
    for (const r of own) lines.push(`  ${r.budget.padEnd(a)}  ${r.files.padEnd(b)}  ${n(r.bytes)}  ${n(r.max)}  ${n(r.max - r.bytes)}${r.bytes > r.max ? '  OVER' : ''}`);
    lines.push('');
  }
  lines.push(`Measured only by src/test/widget/templateRules.test.ts: ${TEST_ONLY.join(', ')}.`);
  return lines.join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const rows = await measureBudgets();
  console.log(formatReport(rows));
  if (rows.some((r) => r.bytes > r.max)) process.exitCode = 1;
}
