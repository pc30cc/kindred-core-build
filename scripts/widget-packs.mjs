#!/usr/bin/env node
/**
 * The visitor language packs from the command line (docs/visitor-widget/P2A.md §3):
 *
 *   node scripts/widget-packs.mjs check [<id>…]   what is wrong with the packs
 *                                                 (all the languages without ids); exits 1
 *   node scripts/widget-packs.mjs template <id>   an empty pack for <id>, on stdout: the key
 *                                                 order, each word as "" to be filled in
 *   node scripts/widget-packs.mjs words [section] every word with its English, Persian and
 *                                                 Turkish, its limit and its rule, as a table
 */
import { COUNTED, PACK_SECTIONS, maxTextWidth, packProblems } from '../shared/visitorLanguagePack.ts';
import { VISITOR_LANGUAGES, visitorLanguage } from '../shared/visitorLanguages.ts';
import { BUILT_IN, PACKS_DIR, readPack, readWidgetWords } from './build/widgetLocales.mjs';

const [command, ...args] = process.argv.slice(2);
const reference = readWidgetWords();

if (command === 'check') {
  const ids = args.length ? args : VISITOR_LANGUAGES.map((l) => l.id).filter((id) => !BUILT_IN.includes(id));
  let bad = false;
  for (const id of ids) {
    const language = visitorLanguage(id);
    if (!language || BUILT_IN.includes(language.id)) { console.error(`${id}: not a pack language`); bad = true; continue; }
    const pack = readPack(language.id);
    const problems = pack ? packProblems(pack, reference, language.id, language) : [{ at: 'pack', problem: `${PACKS_DIR}/${language.file}.json does not exist` }];
    console.log(`${language.id}: ${problems.length ? `${problems.length} problem(s)` : 'may ship'}`);
    for (const p of problems) console.log(`  ${p.at}: ${p.problem}`);
    bad ||= problems.length > 0;
  }
  process.exit(bad ? 1 : 0);
} else if (command === 'template' && visitorLanguage(args[0])) {
  const pack = { id: visitorLanguage(args[0]).id, review: 'machine', sameAsEnglish: {}, units: [] };
  for (const section of PACK_SECTIONS) pack[section] = Object.fromEntries(Object.keys(reference[section].en).map((key) => [key, '']));
  console.log(JSON.stringify(pack, null, 2));
} else if (command === 'words') {
  for (const section of args.length ? args : PACK_SECTIONS) {
    for (const [key, en] of Object.entries(reference[section].en)) {
      const { fa, tr } = reference[section];
      const at = `${section}.${key}`;
      console.log([at, JSON.stringify(en), JSON.stringify(fa[key] ?? ''), JSON.stringify(tr[key] ?? ''), `max ${maxTextWidth(en, [fa[key], tr[key]], section)}`, COUNTED[at] ? `counts {${COUNTED[at]}}` : ''].join('\t'));
    }
  }
} else {
  console.error('usage: node scripts/widget-packs.mjs check [<id>…] | template <id> | words [section…]');
  process.exit(2);
}
