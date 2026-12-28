/**
 * The words visitors read in the chat widget and the call widget, by
 * language: where the reference (English, Persian, Turkish) is written, and
 * the packs of every other language (docs/visitor-widget/P2A.md §3).
 *
 * English, Persian and Turkish stay where they are, inside the widget's own
 * files: readWidgetWords() reads them out of those files, so the list of
 * words a pack needs is never a second copy that can go stale. Every other
 * language is one file, shared/visitorPacks/<file>.json: a section per place
 * the words are used in, each with exactly the reference's keys.
 *
 * packProblems() is the gate: the build (scripts/widget-hash.js,
 * scripts/call-widget-hash.js) refuses to ship a pack with a problem, and
 * src/test/widget/visitorPacks.test.ts names each one. Check a pack while
 * writing it with `node scripts/widget-packs.mjs check <id>`.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { PACK_SECTIONS, chatPackOf, packProblems } from '../../shared/visitorLanguagePack.ts';
import { VISITOR_LANGUAGES, visitorLanguage } from '../../shared/visitorLanguages.ts';
import { localeBlocks, runtimeForLocale } from './runtimeLocales.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
export const PACKS_DIR = 'shared/visitorPacks';
/** The languages written inside the widget's own files. */
export const BUILT_IN = ['en', 'fa', 'tr'];

/**
 * The rating's words of `default` (presentation-default.js CSAT), by the
 * names the t1 and t2 extras give the same words. A pack says them once, in
 * `csat`, for all three.
 */
export const CSAT_KEYS = ['csatTitle', 'csatTitleAny', 'csat1', 'csat2', 'csat3', 'csat4', 'csat5', 'csatComment', 'csatSend', 'csatThanks', 'csatRated', 'csatGone', 'csatFailed'];

/** The object literal assigned at `opener` in `source`, evaluated on its own. */
function literalAfter(source, opener, file) {
  const at = source.indexOf(opener);
  if (at === -1 || source.indexOf(opener, at + 1) !== -1) throw new Error(`widget words: ${file} has not exactly one "${opener}"`);
  const from = at + opener.length;
  let end = source.indexOf('};', from);
  while (end !== -1) {
    try {
      return vm.runInNewContext(`(${source.slice(from, end + 1)})`, Object.create(null));
    } catch {
      end = source.indexOf('};', end + 2); // a `};` inside a string
    }
  }
  throw new Error(`widget words: ${file}: "${opener}" does not end`);
}

/** The `// @locale` blocks of an engine, as `{ en: {…}, fa: {…}, tr: {…} }`. */
function blocksOf(source) {
  const { lines, blocks } = localeBlocks(source);
  return vm.runInNewContext(`({${blocks.map((b) => lines.slice(b.start + 1, b.end).join('\n')).join('\n')}})`, Object.create(null));
}

/** A `COPY_KEYS` list with its '|'-separated `DICT`, as `{ en: {key: word} }`. */
function copyOf(source, file) {
  const keys = /var COPY_KEYS = '([^']+)'\.split\(' '\);/.exec(source);
  if (!keys) throw new Error(`widget words: ${file} has no COPY_KEYS`);
  return named(literalAfter(source, 'var DICT = ', file), keys[1].split(' '), file);
}
function named(dict, keys, file) {
  return Object.fromEntries(Object.entries(dict).map(([id, line]) => {
    const words = line.split('|');
    if (words.length !== keys.length) throw new Error(`widget words: ${file} ${id}: ${words.length} words for ${keys.length} names`);
    return [id, Object.fromEntries(keys.map((k, i) => [k, words[i]]))];
  }));
}

/**
 * The words the server puts in the answers of the chat widget, from the
 * tables it reads: launcher, welcome and pill (shared/widgetTextDefaults.ts),
 * the availability's labels (server/services/widget/availability.ts) and the
 * contact topic (shared/chatTemplateCatalog.ts).
 */
function serverWords(read) {
  const defaults = 'shared/widgetTextDefaults.ts';
  const texts = literalAfter(read(defaults), 'WIDGET_TEXT_DEFAULTS: Readonly<Record<WidgetTextLocale, Readonly<Record<WidgetTextKind, string>>>> = ', defaults);
  const presence = 'server/services/widget/availability.ts';
  const labels = literalAfter(read(presence), 'const DEFAULT_LABELS: Record<string, { online: string; offline: string }> = ', presence);
  const catalog = 'shared/chatTemplateCatalog.ts';
  const contact = literalAfter(read(catalog), 'CHAT_TEMPLATE_TOPIC_CONTACT: Readonly<Record<ChatTemplateLocale, string>> = ', catalog);
  return Object.fromEntries(BUILT_IN.map((id) => [id, {
    ...texts[id], availOnline: labels[id].online, availOffline: labels[id].offline, topicContact: contact[id],
  }]));
}

/** The server's own tables that visitors read outside the widget's files: the AI's fixed lines, the reply e-mail. */
function tableWords(read, file, opener) {
  return literalAfter(read(file), opener, file);
}

const pick = (words, keep) => Object.fromEntries(Object.entries(words).map(([id, map]) => [id, Object.fromEntries(Object.entries(map).filter(([k]) => keep(k)))]));

/**
 * Every word visitors read, `{ section: { en: {key: text}, fa: …, tr: … } }`,
 * read out of the sources. `root` is another tree with the same layout.
 */
export function readWidgetWords(root = ROOT) {
  const read = (path) => readFileSync(join(root, path), 'utf8');
  const chat = (name) => read(`public/widget/${name}`);
  const def = chat('presentation-default.js');
  const csat = named(literalAfter(def, 'var CSAT = ', 'presentation-default.js'), CSAT_KEYS, 'presentation-default.js');
  const shared = new Set(CSAT_KEYS);
  return {
    core: blocksOf(chat('runtime.js')),
    t1: copyOf(chat('presentation-t1.js'), 'presentation-t1.js'),
    t1x: pick(copyOf(chat('presentation-t1-x.js'), 'presentation-t1-x.js'), (k) => !shared.has(k)),
    t2: literalAfter(chat('presentation-t2.js'), 'var DICT = ', 'presentation-t2.js'),
    t2x: pick(copyOf(chat('presentation-t2-x.js'), 'presentation-t2-x.js'), (k) => !shared.has(k)),
    csat,
    loader: literalAfter(chat('loader.js'), 'var LOADER_STRINGS = ', 'loader.js'),
    server: serverWords(read),
    call: blocksOf(read('public/call-widget/runtime.js')),
    callx: tableWords(read, 'shared/widgetCallWords.ts', 'CALL_WORDS: Readonly<Record<CallWordLocale, Readonly<Record<CallWordKey, string>>>> = '),
    controls: tableWords(read, 'shared/widgetControlsWords.ts', 'CONTROL_WORDS: Readonly<Record<ControlWordLocale, Readonly<Record<ControlWordKey, string>>>> = '),
    form: tableWords(read, 'shared/widgetFormWords.ts', 'FORM_WORDS: Readonly<Record<FormWordLocale, Readonly<Record<FormWordKey, string>>>> = '),
    flow: tableWords(read, 'shared/widgetFlowWords.ts', 'FLOW_WORDS: Readonly<Record<FlowWordLocale, Readonly<Record<FlowWordKey, string>>>> = '),
    shop: tableWords(read, 'shared/widgetShopWords.ts', 'SHOP_WORDS: Readonly<Record<ShopWordLocale, Readonly<Record<ShopWordKey, string>>>> = '),
    ticket: tableWords(read, 'shared/widgetTicketWords.ts', 'TICKET_WORDS: Readonly<Record<TicketWordLocale, Readonly<Record<TicketWordKey, string>>>> = '),
    ai: tableWords(read, 'shared/aiFixedLines.ts', 'AI_FIXED_LINES: Readonly<Record<AiFixedLineLocale, Readonly<Record<AiFixedLineKey, string>>>> = '),
    mail: tableWords(read, 'shared/visitorMailWords.ts', 'VISITOR_MAIL_WORDS: Readonly<Record<VisitorMailWordLocale, VisitorMailWords>> = '),
  };
}

/** The pack of a language as its file holds it, null when there is none. */
export function readPack(id, root = ROOT) {
  const language = visitorLanguage(id);
  if (!language) throw new Error(`widget words: no visitor language ${id}`);
  const path = join(root, PACKS_DIR, `${language.file}.json`);
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null;
}

/**
 * The packs that ship: `Map` of registry row → pack, in the registry's order.
 * Throws with every problem when one may not ship. A language without a file
 * is not in it, and a widget is then never offered it (manifest.ts).
 */
export function shippablePacks(root = ROOT) {
  let reference;
  const packs = new Map();
  for (const language of VISITOR_LANGUAGES) {
    if (BUILT_IN.includes(language.id)) continue;
    const pack = readPack(language.id, root);
    if (!pack) continue;
    reference ??= readWidgetWords(root);
    const problems = packProblems(pack, reference, language.id, language);
    if (problems.length) {
      throw new Error(`visitor pack ${language.file}.json may not ship:\n${problems.map((p) => `  ${p.at}: ${p.problem}`).join('\n')}`);
    }
    packs.set(language, pack);
  }
  return packs;
}

/** The object the chat widget's language files fill (runtime.js I18n reads it): id → ChatLanguagePack. */
export const CHAT_I18N_GLOBAL = '__gs_i18n';

/** A script that puts one language in `window.__gs_i18n`, before or after the runtime. */
export function chatPackScript(id, pack) {
  return `(window.${CHAT_I18N_GLOBAL} = window.${CHAT_I18N_GLOBAL} || {})[${JSON.stringify(id)}] = ${JSON.stringify(pack)};\n`;
}

/**
 * The chat widget's language files the build makes, as `[name, source]`:
 *   runtime-i18n-<file>.js  every language on its own, for a switch in the
 *                           page (the built-in ones too: their `core` only,
 *                           for their renderers carry the rest);
 *   runtime-<file>.js       the first paint of a pack language: its pack,
 *                           then the runtime with no language of its own.
 * runtime-en.js, -fa.js and -tr.js are not here: runtimeForLocale makes them
 * as before.
 */
export function chatLanguageFiles(root = ROOT) {
  const source = readFileSync(join(root, 'public/widget/runtime.js'), 'utf8');
  const core = blocksOf(source);
  const files = [];
  for (const id of BUILT_IN) {
    const { file, dir, intl } = visitorLanguage(id);
    files.push([`runtime-i18n-${file}.js`, chatPackScript(id, { dir, intl, core: core[id] })]);
  }
  const empty = runtimeForLocale(source, null);
  for (const [language, pack] of shippablePacks(root)) {
    const script = chatPackScript(language.id, chatPackOf(pack, language));
    files.push([`runtime-i18n-${language.file}.js`, script], [`runtime-${language.file}.js`, script + empty]);
  }
  return files;
}

const CALL_CONTENT_FILE = 'runtime-i18n-content.js';

/**
 * The call widget's language files for the pack languages, as
 * `[name, source]`: the strings as runtime-i18n-<id>.js of the built-in ones
 * carries them, with the direction and the Intl tag beside them (`_dir`,
 * `_intl`: no string of the widget starts with "_").
 */
export function callLanguageFiles(root = ROOT) {
  return [...shippablePacks(root)].map(([{ id, file, dir, intl }, pack]) => [
    `runtime-i18n-${file}.js`,
    `(window.__ccw_i18n = window.__ccw_i18n || {})[${JSON.stringify(id)}] = ${JSON.stringify({ _dir: dir, _intl: intl, ...pack.call })};\n`,
  ]);
}

/** The call widget's files that share one hash: those, then the one that brings the workspace's own texts when the visitor switches. */
export function callPackFiles(root = ROOT) {
  return [...callLanguageFiles(root), [CALL_CONTENT_FILE, readFileSync(join(root, 'public/call-widget', CALL_CONTENT_FILE), 'utf8')]];
}
