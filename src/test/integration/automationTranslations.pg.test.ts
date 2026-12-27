// @vitest-environment node
/**
 * The texts of the AI's automations among the workspace's translations
 * (docs/visitor-widget/P2D.md §6), through the real routes on a real
 * PostgreSQL: message triggers, workflow steps and suggested questions are
 * listed and translated; an edited workflow keeps the translation of a step
 * whose words stay; the Activity list names an automation whose message was
 * not sent for its language.
 *
 * Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ContentTextView } from '../../../shared/contentTranslation';
import { createTranslationPgWorld, type Row, type TranslationPgWorld } from './translationPgWorld';

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;

suite('the automations\' texts (real PostgreSQL)', () => {
  let world: TranslationPgWorld;
  let trigger: string;
  let workflow: string;
  let questions: string[];

  const list = async (kind: string, item?: string) => ((await world.get(
    `/api/content-translations/${world.ws}/texts?kind=${kind}&language=tr${item ? `&item=${item}` : ''}`).expect(200)).body as { texts: ContentTextView[] }).texts;
  const publish = async (view: ContentTextView, text: string) => (await world.send('put', `/api/content-translations/${world.ws}/texts`, {
    kind: view.kind, item_id: view.item_id, field: view.field, language: 'tr', text, source_hash: view.source_hash, id: view.id, revision: view.revision, publish: true,
  }).expect(200)).body.text as ContentTextView;
  /** What a Turkish visitor would get of a text now. */
  const read = async (view: ContentTextView) => {
    const { contentTextsFor } = await import('../../../server/services/contentTranslation/resolve.js');
    await world.forget();
    return (await contentTextsFor(world.config, world.ws, 'tr')).find(view.kind, view.item_id, view.field, view.source);
  };
  const steps = async () => ((await world.get(`/api/ai-agent/workflows?workspaceId=${world.ws}`).expect(200)).body.items as Array<{ id: string; steps_json: Row[] }>)
    .find((w) => w.id === workflow)!.steps_json;

  beforeAll(async () => {
    world = await createTranslationPgWorld(DSN!, 'automation_translations');
    world.app.use('/api/content-translations', (await import('../../../server/routes/contentTranslations.js')).contentTranslationsRouter);
    await world.q(
      `INSERT INTO public.widget_edition_settings (edition, visitor_languages) VALUES ('iran', $1), ('international', $1)
       ON CONFLICT (edition) DO UPDATE SET visitor_languages = excluded.visitor_languages`, [JSON.stringify({ enabled: ['en', 'fa', 'tr'], fallback: 'en' })]);
    await world.q(`UPDATE public.widget_settings SET locale = 'en' WHERE workspace_id = $1`, [world.ws]);
    const insert = async (table: string, row: Row) => (await world.q(
      `INSERT INTO public.${table} (workspace_id, ${Object.keys(row).join(', ')}) VALUES ($1, ${Object.keys(row).map((_, i) => `$${i + 2}`).join(', ')}) RETURNING id`,
      [world.ws, ...Object.values(row)]))[0].id as string;
    trigger = await insert('ai_agent_message_triggers', { name: 'Order help', event_type: 'visitor_first_message', action_type: 'send_message', action_json: JSON.stringify({ message: 'Tell us your order number' }) });
    await insert('ai_agent_message_triggers', { name: 'To a person', event_type: 'human_requested', action_type: 'handoff' });
    // As one stored before the steps had ids.
    workflow = await insert('ai_agent_workflows', { name: 'Returns', status: 'paused', steps_json: JSON.stringify([
      { type: 'action', action: { type: 'send_message', message: 'We take it back' } }, { type: 'action', action: { type: 'handoff' } }, { type: 'action', action: { type: 'ask_question', message: 'Which size?' } },
    ]) });
    await insert('ai_agent_workflows', { name: 'Old', status: 'archived', steps_json: JSON.stringify([{ type: 'action', action: { type: 'send_message', message: 'Nobody hears this' } }]) });
    questions = [];
    for (let n = 1; n <= 12; n += 1) {
      questions.push(await insert('ai_agent_qna', { question: `Question ${n}?`, answer: 'Yes', locale: 'en', created_at: `2026-01-01T00:00:${String(n).padStart(2, '0')}Z` }));
    }
    await insert('ai_agent_qna', { question: 'Off?', answer: 'Yes', locale: 'en', enabled: false });
  }, 600_000);
  afterAll(() => world?.close());

  it('each is listed by its own name, whether it is switched on or not; an id that is no row\'s lists nothing', async () => {
    expect((await list('ai_trigger')).map((t) => [t.item_id, t.field, t.source, t.label.params])).toEqual([[trigger, 'message', 'Tell us your order number', { name: 'Order help' }]]);
    expect((await list('ai_workflow')).map((t) => [t.item_id, t.source, t.label.params])).toEqual([
      [workflow, 'We take it back', { name: 'Returns', step: '1' }], [workflow, 'Which size?', { name: 'Returns', step: '3' }],
    ]);
    // The widget offers ten of a language, so the eleventh is nobody's to translate.
    expect((await list('ai_question')).map((t) => t.item_id)).toEqual(questions.slice(0, 10));
    expect((await list('ai_question', questions[3])).map((t) => t.source)).toEqual(['Question 4?']);
    for (const kind of ['ai_trigger', 'ai_workflow', 'ai_question']) expect(await list(kind, 'no-such-row')).toEqual([]);
  });

  it('a step edited in the panel keeps its translation while its words stay, wherever it moves', async () => {
    const [back, size] = await list('ai_workflow');
    const live = await publish(back, 'Geri alıyoruz');
    await publish(size, 'Hangi beden?');
    expect(await read(live)).toBe('Geri alıyoruz');

    const [first, handoff, third] = await steps();
    const added = { type: 'action', action: { type: 'send_message', message: 'One moment' } };
    const reworded = { ...third, action: { ...(third.action as Row), message: 'Which size do you wear?' } };
    await world.send('patch', `/api/ai-agent/workflows/${workflow}`, { workspaceId: world.ws, steps_json: [added, reworded, handoff, first] }).expect(200);

    const now = await list('ai_workflow');
    expect(now.map((t) => [t.source, t.status])).toEqual([['One moment', 'missing'], ['Which size do you wear?', 'outdated'], ['We take it back', 'published']]);
    expect(await read(now[2])).toBe('Geri alıyoruz');
    // Words changed, no fact did: the translation the owner published is still what is said.
    expect(await read(now[1])).toBe('Hangi beden?');
  });

  it('the Activity list names what was not sent for its language, and carries nothing else of a run\'s metadata', async () => {
    const run = (at: string, metadata: Row) => world.q(
      `INSERT INTO public.ai_agent_runs (workspace_id, run_type, status, input_text, created_at, metadata) VALUES ($1, 'auto_reply', 'replied', 'سلام', $2, $3)`, [world.ws, at, JSON.stringify(metadata)]);
    await run('2026-01-01T00:00:03Z', {
      message_triggers: { matched: ['a'], skipped: [{ id: trigger, name: 'Order help', reason: 'language_mismatch' }, { id: 'x', name: 'Later', reason: 'delay_not_supported' }] },
      workflows: { skippedActions: [{ workflow_id: workflow, workflow_name: 'Returns', action_type: 'send_message', reason: 'language_mismatch' }] },
      prompt: 'the whole prompt',
    });
    await run('2026-01-01T00:00:02Z', { message_triggers: { skipped: [{ id: trigger, name: 'Order help', reason: 'conditions_not_met' }] } });
    await run('2026-01-01T00:00:01Z', {});
    const { runs } = (await world.get(`/api/ai-agent/runs?workspaceId=${world.ws}&page=1`).expect(200)).body as { runs: Row[] };
    expect(runs.map((r) => r.unsent_for_language)).toEqual([['Order help', 'Returns'], undefined, undefined]);
    for (const one of runs) expect(Object.keys(one)).not.toEqual(expect.arrayContaining([expect.stringMatching(/metadata|skips/)]));
  });
});
