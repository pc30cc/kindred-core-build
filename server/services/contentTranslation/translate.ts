/**
 * One turn of AI Translate (docs/visitor-widget/P2D.md §7.3). It runs only
 * because a person pressed it after reading what it uses, takes only what is
 * missing or outdated unless they asked again by name, and writes drafts:
 * never what is published, never over what somebody wrote meanwhile.
 */
import type { ServerConfig } from '../../config.js';
import { memberLimitKey } from '../../lib/workspaceId.js';
import {
  CONTENT_TRANSLATION_LIMITS, contentTakenByAi,
  type ContentTextKey, type ContentTranslationFailure, type ContentTranslationResult,
} from '../../../shared/contentTranslation.js';
import { contentUnits } from '../../../shared/contentUnits.js';
import { sameLanguage } from '../../../shared/translationLanguage.js';
import { resolveAIConfig } from '../ai/index.js';
import {
  ContentRefused, cleanTranslation, editorKind, findRow, findText, hashOf, kindInPlan, requireContentPlan, requireLanguages, statusOf, textView,
  type ContentEditor, type EditorKind,
} from './edit.js';
import type { ContentText } from './registry.js';
import { readRows, saveDraft, type ContentRow } from './store.js';
import { translateUnit, unitHashOf, unitMax, type Press, type UnitOutcome, type UnitWork } from './units.js';

// ─── One request at a time ────────────────────────────────────────────────

const running = new Set<string>();
const windows = new Map<string, { count: number; startedAt: number }>();

/** Whether this is one of the `max` requests of a minute `key` has. */
export function withinMinute(key: string, max: number): boolean {
  const now = Date.now();
  let window = windows.get(key);
  if (!window || now - window.startedAt > 60_000) {
    if (windows.size > 5_000) windows.clear();
    windows.set(key, window = { count: 0, startedAt: now });
  }
  if (window.count >= max) return false;
  window.count += 1;
  return true;
}

/** The person's turn; the returned function gives it back. Null while another is running, or at the limit. */
function takeTurn(key: string): (() => void) | null {
  if (running.has(key) || !withinMinute(key, CONTENT_TRANSLATION_LIMITS.aiPerMinute)) return null;
  running.add(key);
  return () => { running.delete(key); };
}

/** Test-only: every person starts a new minute. */
export function __resetContentTranslationLimits(): void {
  running.clear();
  windows.clear();
}

// ─── What is asked for ────────────────────────────────────────────────────

/** Whether AI Translate takes this text; `again`: also what has a translation, or a person's draft. Never the owner's own words, or a text in this language already. */
export function aiTakes(
  text: ContentText, row: ContentRow | null | undefined, language: string, sourceLanguage: string | null, again: boolean,
): boolean {
  if (text.own?.[language] || sameLanguage(text.sourceLanguage ?? sourceLanguage, language)) return false;
  return again || contentTakenByAi(statusOf(text, row, language, sourceLanguage), row?.draft_origin);
}

/** The passages of a text to ask about, and the text put together from their answers. */
export function workOf(text: ContentText, sourceLanguage: string | null) {
  const { units, join } = contentUnits(text.source ?? '', text.format);
  const common = { format: text.format, max: unitMax(text), source: text.sourceLanguage ?? sourceLanguage };
  return { join, works: units.map((unit): UnitWork | null => (unit.words ? { ...common, unit } : null)) };
}

interface Job {
  key: ContentTextKey;
  kind: EditorKind;
  text: ContentText;
  row: ContentRow | null;
  works: Array<UnitWork | null>;
  join: ReturnType<typeof contentUnits>['join'];
  outcomes: Array<UnitOutcome | null>;
  left: number;
}

const STOPS: ReadonlySet<ContentTranslationFailure> = new Set(['ai_allowance_exhausted', 'billing_rate_not_configured']);

export async function translateTexts(
  editor: ContentEditor, press: { requestId: string; language: string; texts: readonly ContentTextKey[]; again: boolean },
): Promise<{ results: ContentTranslationResult[]; stopped: ContentTranslationFailure | null }> {
  const { config, workspaceId, actorId } = editor;
  const kinds = new Map<string, EditorKind>();
  for (const { kind } of press.texts) if (!kinds.has(kind)) kinds.set(kind, await editorKind(editor, kind));
  await requireContentPlan(editor, 'ai');
  const { sourceLanguage } = await requireLanguages(editor, [press.language]);
  for (const kind of kinds.values()) if (!(await kindInPlan(editor, kind))) throw new ContentRefused(404, 'content_not_found');

  const giveBack = takeTurn(memberLimitKey(workspaceId, actorId));
  if (!giveBack) throw new ContentRefused(429, 'rate_limited');
  try {
    return await turn(config, editor, press, kinds, sourceLanguage);
  } finally {
    giveBack();
  }
}

async function turn(
  config: ServerConfig, editor: ContentEditor, press: { requestId: string; language: string; texts: readonly ContentTextKey[]; again: boolean },
  kinds: ReadonlyMap<string, EditorKind>, sourceLanguage: string | null,
): Promise<{ results: ContentTranslationResult[]; stopped: ContentTranslationFailure | null }> {
  const { workspaceId, actorId } = editor;
  const { language } = press;
  const deadline = Date.now() + CONTENT_TRANSLATION_LIMITS.aiSeconds * 1000;
  const keyOf = (key: ContentTextKey) => `${key.kind}\u0000${key.item_id}\u0000${key.field}`;
  const asked = new Map(press.texts.map((key) => [keyOf(key), { kind: key.kind, item_id: key.item_id, field: key.field }]));
  const results = new Map<string, ContentTranslationResult>();
  const answer = (key: ContentTextKey, result: Pick<ContentTranslationResult, 'status' | 'error' | 'text'>) => results.set(keyOf(key), { ...key, ...result });

  // The texts and their rows, once an item.
  const items = new Map([...asked.values()].map((key) => [`${key.kind}\u0000${key.item_id}`, key]));
  const originals = new Map<string, ContentText>();
  const rows = new Map<string, ContentRow>();
  await Promise.all([...items.values()].map(async ({ kind, item_id }) => {
    const [page, stored] = await Promise.all([
      kinds.get(kind)!.list({ config, workspaceId, itemId: item_id || undefined, limit: 200 }),
      readRows(config, { workspaceId, kind, language, itemId: item_id }),
    ]);
    for (const text of page.texts) originals.set(keyOf({ kind, item_id: text.itemId, field: text.field }), text);
    for (const row of stored) rows.set(keyOf(row), row);
  }));

  const jobs: Job[] = [];
  let characters = 0;
  for (const key of asked.values()) {
    const text = originals.get(keyOf(key));
    const row = rows.get(keyOf(key)) ?? null;
    const kind = kinds.get(key.kind)!;
    // Its original went away since the press.
    if (!text) { answer(key, { status: 'failed', error: 'source_changed' }); continue; }
    if (!aiTakes(text, row, language, sourceLanguage, press.again)) {
      answer(key, { status: 'kept', text: textView(kind, text, row, language, sourceLanguage) });
      continue;
    }
    const { works, join } = workOf(text, sourceLanguage);
    if (works.every((w) => !w)) { answer(key, { status: 'failed', error: 'nothing_to_translate' }); continue; }
    if (works.some((w) => w?.unit.tooLong)) { answer(key, { status: 'failed', error: 'content_too_long' }); continue; }
    const length = text.source?.length ?? 0;
    // One text may be longer than a turn; more than one may not.
    if (jobs.length && characters + length > CONTENT_TRANSLATION_LIMITS.aiChars) { answer(key, { status: 'more' }); continue; }
    characters += length;
    jobs.push({ key, kind, text, row, works, join, outcomes: works.map(() => null), left: works.filter(Boolean).length });
  }

  let stopped: ContentTranslationFailure | null = null;
  if (jobs.length) {
    const call: Press = {
      workspaceId, actorId, requestId: press.requestId, target: language, again: press.again,
      // Read before any claim: its deadline decides how long a claim is held.
      route: await resolveAIConfig(config, workspaceId).catch(() => null),
    };
    // A passage that stands in two of the texts is asked for once.
    const inTurn = new Map<string, Promise<UnitOutcome>>();
    const translate = (work: UnitWork): Promise<UnitOutcome> => {
      const hash = unitHashOf(work);
      const known = inTurn.get(hash);
      if (known) return known;
      const started = translateUnit(config, call, work);
      inTurn.set(hash, started);
      return started;
    };
    const queue = jobs.flatMap((job) => job.works.flatMap((work, i) => (work ? [{ job, work, i }] : [])));
    const worker = async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        const { job, work, i } = next;
        const outcome: UnitOutcome = stopped ? { status: 'failed', error: stopped }
          : Date.now() >= deadline ? { status: 'more' }
            : await translate(work);
        if (outcome.status === 'failed' && STOPS.has(outcome.error)) stopped = outcome.error;
        job.outcomes[i] = outcome;
        job.left -= 1;
        // As soon as a text is whole, so that what is paid for is there even if the rest is not.
        if (job.left === 0) answer(job.key, await finishText(editor, job, language, sourceLanguage));
      }
    };
    // Every worker ends before the person's turn does, also when one could not go on.
    const ended = await Promise.allSettled(Array.from({ length: CONTENT_TRANSLATION_LIMITS.aiConcurrency }, worker));
    const broken = ended.find((e): e is PromiseRejectedResult => e.status === 'rejected');
    if (broken) throw broken.reason;
  }
  return { results: [...asked.keys()].map((key) => results.get(key)!), stopped };
}

async function finishText(
  editor: ContentEditor, job: Job, language: string, sourceLanguage: string | null,
): Promise<Pick<ContentTranslationResult, 'status' | 'error' | 'text'>> {
  const { config, workspaceId, actorId } = editor;
  const outcomes = job.outcomes.filter((o): o is UnitOutcome => o !== null);
  const failure = outcomes.find((o) => o.status === 'failed');
  // The rest of an article is still asked for: only the failed passage is bought at the next press.
  if (outcomes.some((o) => o.status === 'more')) return { status: 'more' };
  if (failure?.status === 'failed') return { status: 'failed', error: failure.error };

  const text = cleanTranslation(job.join(job.outcomes.map((o) => (o?.status === 'done' ? o.text : null))), job.text.format);
  if (!text || text.length > CONTENT_TRANSLATION_LIMITS.storedChars) return { status: 'failed', error: 'invalid_answer' };

  const now = await findText(editor, job.kind, job.key);
  if (!now || hashOf(now) !== hashOf(job.text)) return { status: 'failed', error: 'source_changed' };
  const view = (row: ContentRow | null) => textView(job.kind, now, row, language, sourceLanguage);
  // The owner wrote this language on the text's own screen meanwhile.
  if (now.own?.[language]) return { status: 'kept', text: view(job.row) };
  const saved = await saveDraft(config, {
    workspace_id: workspaceId, kind: job.kind.id, item_id: job.key.item_id, field: job.key.field, language,
    text, state: 'generated', origin: 'ai', source_hash: hashOf(now),
  }, job.row, actorId);
  return saved ? { status: 'draft', text: view(saved) } : { status: 'kept', text: view(await findRow(editor, job.key, language)) };
}
