/**
 * One unit of a text translated by the AI (docs/visitor-widget/P2D.md §7.2):
 * bought once per workspace, language and content, whichever text it stands
 * in. The stored answer keeps its marks and is put back into the text each
 * time it is read, so a changed link or number format costs nothing.
 *
 * Money: the claim says who may ask, one try is one billing run
 * (contentUnitRunKey), and the answer is stored before the run is closed.
 * Logs hold ids and codes, never a text.
 */
import type { ServerConfig } from '../../config.js';
import {
  CONTENT_TRANSLATION_ENTRY_POINT, contentUnitRunKey, type ContentTranslationFailure,
} from '../../../shared/contentTranslation.js';
import type { ContentUnit } from '../../../shared/contentUnits.js';
import { translationMaxTokens } from '../../../shared/messageTranslation.js';
import { certainLanguage, sameLanguage } from '../../../shared/translationLanguage.js';
import type { RoutedAIConfig } from '../ai/routing.js';
import { cameBackUnchanged, completeTranslation, translationLeaseSeconds } from '../translation/complete.js';
import { unitHash } from './hash.js';
import { CONTENT_TRANSLATION_SYSTEM_PROMPT, contentTranslationPrompt } from './prompt.js';
import type { ContentText } from './registry.js';
import { claimUnit, finishUnit, type UnitRow } from './store.js';

/** A unit with what else makes it the same work: the text's form, and for a label its limit. */
export interface UnitWork {
  unit: ContentUnit;
  format: ContentText['format'];
  max: number | null;
  source: string | null;
}

/** A label has to fit; another text's length is not the model's business. */
export const unitMax = (text: Pick<ContentText, 'format' | 'max'>): number | null => (text.format === 'label' || text.format === 'name' ? text.max : null);
export const unitHashOf = (work: UnitWork): string => unitHash({ format: work.format, max: work.max, source: work.source, text: work.unit.text });

export type UnitOutcome =
  | { status: 'done'; text: string }
  | { status: 'failed'; error: ContentTranslationFailure }
  /** Another request is at it. */
  | { status: 'more' };

/** What a person pressed. */
export interface Press {
  workspaceId: string;
  actorId: string;
  requestId: string;
  target: string;
  again: boolean;
  route: RoutedAIConfig | null;
}

/** Reads the unit's answer, or buys it. Throws only when the database cannot be read or written. */
export async function translateUnit(config: ServerConfig, press: Press, work: UnitWork): Promise<UnitOutcome> {
  const hash = unitHashOf(work);
  const claim = (again: boolean) => claimUnit(config, {
    workspaceId: press.workspaceId, hash, target: press.target, requestId: press.requestId, actorId: press.actorId,
    again, leaseSeconds: translationLeaseSeconds(press.route),
  });
  let { outcome, unit } = await claim(press.again);
  if (outcome === 'existing' && unit.status === 'ready') {
    const text = work.unit.restore(unit.translated_text ?? '', press.target);
    if (text !== null) return { status: 'done', text };
    // Its marks no longer fit the text around it: this answer is no use here.
    ({ outcome, unit } = await claim(true));
    if (outcome === 'existing' && unit.status === 'ready') return { status: 'failed', error: 'protected_text_changed' };
  }
  if (outcome === 'attempts_used') return { status: 'failed', error: 'attempts_used' };
  if (outcome === 'existing') {
    return unit.status === 'pending' ? { status: 'more' } : { status: 'failed', error: (unit.error_code ?? 'ai_unavailable') as ContentTranslationFailure };
  }
  return buyUnit(config, press, work, hash, unit);
}

async function buyUnit(config: ServerConfig, press: Press, work: UnitWork, hash: string, claimed: UnitRow): Promise<UnitOutcome> {
  const startedAt = Date.now();
  const { text: asked } = work.unit;
  const { result, close } = await completeTranslation(config, {
    workspaceId: press.workspaceId,
    runKey: contentUnitRunKey(claimed.id, claimed.attempt),
    entryPoint: CONTENT_TRANSLATION_ENTRY_POINT,
    payload: { unit: hash, attempt: claimed.attempt },
    systemPrompt: CONTENT_TRANSLATION_SYSTEM_PROMPT,
    prompt: contentTranslationPrompt({ target: press.target, source: work.source, format: work.format, max: work.max, text: asked }),
    maxTokens: translationMaxTokens(asked.length),
    route: press.route,
  });

  let outcome: UnitOutcome;
  if (result.ok === false) outcome = { status: 'failed', error: result.code };
  else {
    const proved = certainLanguage(asked);
    const text = work.unit.restore(result.text, press.target);
    if (cameBackUnchanged(result.text, asked) && proved && !sameLanguage(proved, press.target)) outcome = { status: 'failed', error: 'invalid_answer' };
    else if (text === null) outcome = { status: 'failed', error: 'protected_text_changed' };
    else outcome = { status: 'done', text };
  }

  let stored: UnitRow | null;
  try {
    if (outcome.status === 'done' && result.ok) {
      stored = await finishUnit(config, claimed, { text: result.text }).catch(() => {
        // A text the database does not take is an answer that was lost, said so.
        outcome = { status: 'failed', error: 'answer_lost' };
        return finishUnit(config, claimed, { error: 'answer_lost' });
      });
    } else stored = await finishUnit(config, claimed, { error: outcome.status === 'failed' ? outcome.error : 'ai_unavailable' });
  } finally {
    await close();
  }
  console.info('[content-translation]', JSON.stringify({
    unit: claimed.id, attempt: claimed.attempt, status: stored?.status ?? 'dropped',
    ...(stored?.error_code ? { error: stored.error_code } : {}), ms: Date.now() - startedAt,
  }));
  // The claim ran out and another request has it: its outcome counts.
  return stored ? outcome : { status: 'more' };
}
