#!/usr/bin/env node
/**
 * Writes shared/visitorLanguageReview.json, what Super Admin → Visitor
 * languages says about each language (shared/visitorLanguageReview.ts):
 *
 *   node scripts/visitor-language-review.mjs               the words, read again; the measured part stays
 *   node scripts/visitor-language-review.mjs --fit <file>  and what the layout matrix measured
 *                                                          (e2e writes test-results/visitor-language-fit.json)
 *   node scripts/visitor-language-review.mjs --check       writes nothing; exits 1 when the words' part is
 *                                                          not what the packs give
 *
 * Run it after any change of a pack or of a word of the widgets.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { FREE_SECTIONS, PACK_SECTIONS, directionProblem, hasWords, packProblems, wantedPlaceholders } from '../shared/visitorLanguagePack.ts';
import { VISITOR_LANGUAGES } from '../shared/visitorLanguages.ts';
import { BUILT_IN, readPack, readWidgetWords } from './build/widgetLocales.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const REVIEW_FILE = 'shared/visitorLanguageReview.json';

/**
 * English, Persian and Turkish are written in the widgets by hand, without a
 * pack's rules for width and plurals: what can be held to them is that every
 * word is there, with its placeholders, in its own script.
 */
function builtInProblems(reference, language) {
  const out = [];
  for (const section of PACK_SECTIONS) {
    for (const [key, source] of Object.entries(reference[section].en)) {
      const at = `${section}.${key}`;
      const text = reference[section][language.id]?.[key];
      if (typeof text !== 'string') {
        // Turkish takes the comma and the byte units from the English table (presentation-t2.js).
        if (hasWords(source)) out.push({ at, check: 'missing', problem: 'missing' });
        continue;
      }
      const wanted = wantedPlaceholders(at, source);
      const has = wantedPlaceholders(at, text);
      if (has !== wanted) out.push({ at, check: 'placeholders', problem: `placeholders ${has || 'none'}, not ${wanted || 'none'}` });
      const turned = directionProblem(text, language, text === source);
      if (turned) out.push({ at, check: 'direction', problem: turned });
    }
  }
  return out;
}

/** The words' part of every language of the registry that has words. */
export function reviewWords(root = ROOT) {
  const reference = readWidgetWords(root);
  const total = PACK_SECTIONS.reduce((n, section) => n + Object.keys(reference[section].en).length, 0);
  const print = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 12);
  const out = {};
  for (const language of VISITOR_LANGUAGES) {
    const builtIn = BUILT_IN.includes(language.id);
    const pack = builtIn ? null : readPack(language.id, root);
    if (!builtIn && !pack) continue;
    const words = builtIn
      ? Object.fromEntries(PACK_SECTIONS.map((s) => [s, reference[s][language.id]]))
      : Object.fromEntries(PACK_SECTIONS.map((s) => [s, pack[s]]));
    out[language.id] = {
      // What the layout was measured with: the AI's lines and the e-mail are drawn by neither widget.
      print: print(Object.fromEntries(Object.entries(words).filter(([section]) => !FREE_SECTIONS.includes(section)))),
      words: {
        total,
        sameAsEnglish: builtIn ? 0 : Object.keys(pack.sameAsEnglish ?? {}).length,
        problems: builtIn ? builtInProblems(reference, language) : packProblems(pack, reference, language.id, language),
      },
    };
  }
  return out;
}

/**
 * The whole file: the words as they are now, and what was measured: `fit`
 * (`{ at, print, chat, call, languages: { [id]: { words, cut } } }`), else
 * what `before` held.
 */
export function buildReview({ root = ROOT, before = {}, fit = null } = {}) {
  return Object.fromEntries(Object.entries(reviewWords(root)).map(([id, review]) => {
    const seen = fit?.languages?.[id];
    return [id, {
      ...review,
      fit: seen ? { at: fit.at, print: fit.print, words: seen.words, chat: fit.chat, call: fit.call, cut: seen.cut } : before[id]?.fit ?? null,
    }];
  }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const file = resolve(ROOT, REVIEW_FILE);
  const before = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
  const at = args.indexOf('--fit');
  const fit = at === -1 ? null : JSON.parse(readFileSync(args[at + 1], 'utf8'));
  const next = `${JSON.stringify(buildReview({ before, fit }), null, 1)}\n`;
  if (args.includes('--check')) {
    if (!existsSync(file) || readFileSync(file, 'utf8') !== next) {
      console.error(`${REVIEW_FILE} is not what the packs give: run node scripts/visitor-language-review.mjs`);
      process.exit(1);
    }
  } else {
    writeFileSync(file, next);
  }
  for (const [id, r] of Object.entries(JSON.parse(next))) {
    console.log(`${id}: ${r.words.problems.length} problem(s) in ${r.words.total} words, ${r.fit ? `${r.fit.cut.length} cut off (${r.fit.at})` : 'layout not measured'}`);
    for (const p of r.words.problems) console.log(`  ${p.at}: ${p.check}: ${p.problem}`);
  }
}
