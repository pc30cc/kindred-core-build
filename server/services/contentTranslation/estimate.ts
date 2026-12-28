/**
 * What pressing AI Translate would take and about what it would use
 * (docs/visitor-widget/P2D.md §7.3). Costs nothing, asks no model and writes
 * nothing. The figure is an assumption, called "about" in the panel; the
 * charge is what each answer used, by its model's rate card.
 */
import {
  CONTENT_KINDS, CONTENT_TRANSLATION_LIMITS, type ContentTextKey, type ContentTranslationEstimate,
} from '../../../shared/contentTranslation.js';
import { conversationCostIrr } from '../../../shared/ai/conversationCost.js';
import { memberLimitKey } from '../../lib/workspaceId.js';
import { modelKey, readOpenPrices } from '../ai/catalog.js';
import { inCurrency, priceContextFor } from '../ai/customerPrice.js';
import { resolveAIConfig } from '../ai/index.js';
import { accountCurrency } from '../billing/account/index.js';
import { mayEditKind } from './access.js';
import {
  ContentRefused, allTexts, editorKind, findText, kindInPlan, requireContentPlan, requireLanguages, type ContentEditor, type EditorKind,
} from './edit.js';
import { contentKind, type ContentText } from './registry.js';
import { readRows, readyUnits, type ContentRow } from './store.js';
import { aiTakes, withinMinute, workOf } from './translate.js';
import { unitHashOf } from './units.js';

/** Tokens of the instructions and the JSON around one passage. */
const UNIT_OVERHEAD_TOKENS = 350;
/** A translation against its original. */
const GROWTH = 1.3;

const OTHER_SCRIPT = /[^\p{Script=Latin}\p{Script=Common}]/gu;
/** About four Latin letters a token, about two of any other script. */
function tokensOf(text: string): number {
  const others = text.match(OTHER_SCRIPT)?.length ?? 0;
  return (text.length - others) / 4 + others / 2;
}
/** The output's tokens, from the script it will be in. */
function outputTokens(text: string, target: string): number {
  const script = new Intl.Locale(target).maximize().script;
  return (text.length * GROWTH) / (script === 'Latn' ? 4 : 2);
}

/** Runs `work` over the list, a few at a time. */
async function each<T>(list: readonly T[], work: (item: T) => Promise<void>): Promise<void> {
  const queue = [...list];
  await Promise.all(Array.from({ length: 5 }, async () => {
    for (let next = queue.shift(); next !== undefined; next = queue.shift()) await work(next);
  }));
}

const textKey = (kind: string, item: string, field: string): string => `${kind}\u0000${item}\u0000${field}`;

/** The texts that may be taken, by name or by kind (a name only by name). */
async function candidates(editor: ContentEditor, ask: { kinds?: readonly string[]; texts?: readonly ContentTextKey[] }): Promise<Array<{ kind: EditorKind; text: ContentText }>> {
  const { config, workspaceId, rights } = editor;
  if (ask.texts) {
    const found: Array<{ kind: EditorKind; text: ContentText } | null> = ask.texts.map(() => null);
    const kinds = new Map<string, EditorKind>();
    for (const { kind } of ask.texts) if (!kinds.has(kind)) kinds.set(kind, await editorKind(editor, kind));
    for (const kind of kinds.values()) if (!(await kindInPlan(editor, kind))) throw new ContentRefused(404, 'content_not_found');
    await each([...ask.texts.entries()], async ([i, key]) => {
      const kind = kinds.get(key.kind)!;
      const text = await findText(editor, kind, key);
      if (text) found[i] = { kind, text };
    });
    const seen = new Set<string>();
    return found.filter((f): f is { kind: EditorKind; text: ContentText } => {
      const key = f && textKey(f.kind.id, f.text.itemId, f.text.field);
      return !!key && !seen.has(key) && !!seen.add(key);
    });
  }
  const kinds: EditorKind[] = [];
  if (ask.kinds) for (const id of new Set(ask.kinds)) kinds.push(await editorKind(editor, id));
  else for (const { id } of CONTENT_KINDS) {
    const kind = contentKind(id);
    if (kind && mayEditKind(rights, kind.info)) kinds.push(kind);
  }
  const lists = await Promise.all(kinds.map(async (kind) => ((await kindInPlan(editor, kind))
    ? (await allTexts(config, workspaceId, kind)).filter((t) => t.format !== 'name').map((text) => ({ kind, text })) : [])));
  return lists.flat();
}

export async function estimateTranslation(
  editor: ContentEditor, ask: { languages: readonly string[]; kinds?: readonly string[]; texts?: readonly ContentTextKey[]; again?: boolean },
): Promise<Record<string, ContentTranslationEstimate>> {
  const { config, workspaceId } = editor;
  const languages = [...new Set(ask.languages)];
  await requireContentPlan(editor, 'ai');
  const { sourceLanguage } = await requireLanguages(editor, languages);
  if (!withinMinute(`estimate ${memberLimitKey(workspaceId, editor.actorId)}`, CONTENT_TRANSLATION_LIMITS.estimatesPerMinute)) throw new ContentRefused(429, 'rate_limited');
  const texts = await candidates(editor, ask);

  const rows = new Map<string, ContentRow>();
  await each([...new Set(texts.map((t) => t.kind.id))].flatMap((kind) => languages.map((language) => ({ kind, language }))), async ({ kind, language }) => {
    for (const row of await readRows(config, { workspaceId, kind, language })) rows.set(`${language}\u0000${textKey(kind, row.item_id, row.field)}`, row);
  });
  const takenBy = texts.map(({ kind, text }) => languages.filter((language) =>
    aiTakes(text, rows.get(`${language}\u0000${textKey(kind.id, text.itemId, text.field)}`), language, sourceLanguage, ask.again === true)));

  // What each text is asked in. An article's text is read now, one after the other, and not kept.
  type Asked = { hash: string; tokens: number; output: Record<string, number> };
  const works: Array<{ characters: number; asked: Asked[] } | null> = texts.map(() => null);
  await each([...texts.entries()].filter(([i]) => takenBy[i].length), async ([i, { kind, text }]) => {
    const whole = text.source === null ? await findText(editor, kind, { item_id: text.itemId, field: text.field }) : text;
    if (whole?.source == null) return;
    const all = workOf(whole, sourceLanguage).works.flatMap((w) => (w ? [w] : []));
    works[i] = {
      characters: whole.source.length,
      // One passage too long to send: nothing of the text is asked.
      asked: all.some((w) => w.unit.tooLong) ? [] : all.map((w) => ({
        hash: unitHashOf(w), tokens: tokensOf(w.unit.text) + UNIT_OVERHEAD_TOKENS,
        output: Object.fromEntries(takenBy[i].map((language) => [language, outputTokens(w.unit.text, language)])),
      })),
    };
  });

  const hashes = [...new Set(works.flatMap((w) => w?.asked.map((a) => a.hash) ?? []))];
  const [ready, priceOf] = await Promise.all([
    ask.again ? new Set<string>() : readyUnits(config, workspaceId, hashes, languages), pricing(editor),
  ]);

  return Object.fromEntries(languages.map((language) => {
    const out: ContentTranslationEstimate = { keys: [], characters: 0, paid_before: 0, skipped: 0, cost: null };
    const counted = new Set<string>();
    let input = 0;
    let output = 0;
    texts.forEach(({ kind, text }, i) => {
      const work = works[i];
      if (!work || !takenBy[i].includes(language)) return;
      out.keys.push({ kind: kind.id, item_id: text.itemId, field: text.field });
      out.characters += work.characters;
      if (!work.asked.length) { out.skipped += 1; return; }
      const open = work.asked.filter((a) => !ready.has(`${a.hash}|${language}`));
      if (!open.length) out.paid_before += 1;
      for (const a of open) {
        if (counted.has(a.hash)) continue;
        counted.add(a.hash);
        input += a.tokens;
        output += a.output[language];
      }
    });
    out.cost = priceOf(Math.ceil(input), Math.ceil(output));
    return [language, out];
  }));
}

/** Tokens as the account's money at the first model of the workspace's route; null without a price, a rate or a model. */
async function pricing(editor: ContentEditor): Promise<(input: number, output: number) => ContentTranslationEstimate['cost']> {
  const { config, workspaceId } = editor;
  const [route, prices, currency] = await Promise.all([resolveAIConfig(config, workspaceId), readOpenPrices(config), accountCurrency(config, workspaceId)]);
  const price = route && prices.get(modelKey(route.provider, route.model));
  if (!price) return () => null;
  const context = await priceContextFor(config, currency, undefined, workspaceId);
  const cost = (input: number, output: number): number | null => inCurrency(conversationCostIrr({
    price, fxUsdToIrr: context.fxUsdToIrr, multiplier: context.multiplier, profile: { input_tokens: input, output_tokens: output },
  }), context);
  // A large sum, so that a missing price is told from a small sum.
  if (!cost(1_000_000, 1_000_000)) return () => null;
  // Never told as less than it may be: a whole Rial, a whole cent.
  const step = context.currency === 'IRR' ? 1 : 0.01;
  return (input, output) => {
    if (!input && !output) return { amount: 0, currency: context.currency };
    const amount = cost(input, output) ?? 0;
    return { amount: Math.max(step, Number((Math.ceil(amount / step - 1e-9) * step).toFixed(2))), currency: context.currency };
  };
}
