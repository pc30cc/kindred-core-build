/**
 * The visitor side of guided flows as docs/visitor-widget/P3B.md §4.3 has it,
 * in memory, for the widget's own tests: the moves and the blocks are the
 * shared model's (shared/widgetFlows.ts), as the server's are. Its answers are
 * the contract's; the real routes are proven by widgetFlowsRoutes.pg.test.ts
 * and e2e/flowsFullStack.spec.ts.
 */
import {
  applyFlowAct, canGoBack, flowAnswerLines, flowBlocks, flowDepartment, flowStart, flowSummaryBody,
  type FlowAct, type FlowDocument, type FlowPath, type FlowState, type FlowWorld,
} from '../../../../shared/widgetFlows';
import { FLOW_WORDS } from '../../../../shared/widgetFlowWords';
import type { PublicForm } from '../../../../shared/widgetForms';
import type { ApiAnswer, Dict } from '../coreFeaturesHarness';

export const FLOW = '33333333-3333-4333-8333-333333333333';
export const OTHER = '44444444-4444-4444-8444-444444444444';
export const RUN = '55555555-5555-4555-8555-555555555555';
export const CONVERSATION = '66666666-6666-4666-8666-666666666666';
export const SALES = '77777777-7777-4777-8777-777777777777';
export const TECH = '88888888-8888-4888-8888-888888888888';
export const ORDER_FORM: PublicForm = {
  id: '99999999-9999-4999-8999-999999999999', revision: 1, title: '', intro: '',
  fields: [{ id: 'order', type: 'short_text', label: 'شماره سفارش', required: true, editable: true }],
};

const goto = (step: string) => ({ type: 'goto' as const, step });
/** Both flows of the brief in one document, with an article, a page, cards and a long list. */
export const DOCUMENT: FlowDocument = {
  v: 1,
  start: 'topics',
  steps: [
    { id: 'topics', type: 'choices', style: 'quick', text: 'درباره‌ی چیست؟', choices: [
      { id: 'returns', label: 'مرجوعی', action: goto('reason') },
      { id: 'technical', label: 'پشتیبانی فنی', action: goto('teams') },
      { id: 'catalog', label: 'محصولات', action: goto('goods') },
      { id: 'article', label: 'راهنما', action: { type: 'open_article', slug: 'returns-guide' } },
      { id: 'policy', label: 'شرایط', action: { type: 'open_url', url: 'https://shop.example/terms' } },
    ] },
    { id: 'reason', type: 'choices', style: 'quick', text: 'چرا؟', choices: [
      { id: 'size', label: 'اندازه نادرست', action: goto('order1') },
      ...Array.from({ length: 11 }, (_, i) => ({ id: `other${i}`, label: `دلیل ${i + 1}`, action: goto('thanks') })),
    ] },
    { id: 'order1', type: 'form', text: 'شماره سفارش را بنویسید.', form_id: ORDER_FORM.id, next: 'confirm' },
    { id: 'confirm', type: 'choices', style: 'buttons', text: 'دیگر چه؟', choices: [
      { id: 'support', label: 'درخواست پشتیبانی', action: { type: 'handoff' } }, { id: 'done', label: 'همین بود', action: goto('thanks') },
    ] },
    { id: 'teams', type: 'department', text: 'کدام بخش؟', next: 'over' },
    { id: 'over', type: 'handoff', text: 'به همکاران می‌سپاریم.' },
    { id: 'goods', type: 'cards', text: 'محصولات', cards: Array.from({ length: 3 }, (_, i) => ({
      id: `card${i}0`, title: `کفش ${i + 1}`, actions: [0, 1, 2].map((n) => ({ id: `go${i}${n}`, label: `گزینه ${n + 1}`, action: goto('thanks') })),
    })) },
    { id: 'thanks', type: 'finish', text: 'سپاس' },
  ],
} as FlowDocument;

export interface Row { id: string; body: string; sender: string; created_at: string; metadata?: Dict; client_message_id?: string }

export class FlowServer {
  /** Somebody is there for a hand-over. */
  online = true;
  run: { step: number; node: string; path: FlowPath; status: 'active' | 'ended'; outcome: FlowState['outcome']; department: string | null; cid: string | null } | null = null;
  rows: Row[] = [];
  /** What the next request gets instead (taken in order; `lost`: it arrived and the answer did not). */
  next: Array<ApiAnswer | 'lost'> = [];
  acts: Dict[] = [];
  starts: Dict[] = [];
  reads = 0;
  private done = new Set<string>();
  /** What can be done there now; `tickets`: one of theirs can be opened (src/test/widget/tickets). */
  readonly world: FlowWorld = { departments: () => [{ id: SALES, label: 'فروش' }, { id: TECH, label: 'فنی' }], formAsks: () => true, aiAnswers: false, tickets: false };

  constructor(private readonly document: FlowDocument = DOCUMENT) {}

  state(): FlowState {
    const r = this.run!;
    return {
      run_id: RUN, flow_id: FLOW, step: r.step, node: r.node, status: r.status, outcome: r.outcome,
      blocks: flowBlocks(FLOW, this.document, { step: r.node, path: r.path }, {
        article: () => true, imageUrl: () => null, departments: this.world.departments, form: ORDER_FORM,
      }),
      can_back: canGoBack(r.path), conversation_id: r.cid, department_id: r.department,
    };
  }

  private row(body: string, sender: string, extra: Partial<Row> = {}) {
    this.rows.push({ id: `row-${this.rows.length + 1}`, body, sender, created_at: new Date(Date.now() + this.rows.length).toISOString(), ...extra });
  }
  private summary() {
    const r = this.run!;
    r.cid = r.cid || CONVERSATION;
    const lines = flowAnswerLines(FLOW, this.document, r.path);
    const body = flowSummaryBody(FLOW_WORDS.fa.summary, lines);
    const own = this.rows.find((x) => x.metadata?.kind === 'flow_summary');
    if (own) own.body = body;
    else if (lines.length) this.row(body, 'bot', { metadata: { kind: 'flow_summary', v: 1 } }); // (`run_id` is not for visitors: realtime/publish.ts)
  }

  private act(body: Dict): ApiAnswer {
    const r = this.run!;
    this.acts.push(body);
    const { action_id: action, step, node } = body as { action_id: string; step: number; node: string };
    if (this.done.has(action)) return { body: { state: this.state() } };
    if (r.status === 'ended' && !(r.outcome === 'finished' && body.do === 'human')) return { status: 410, body: { error: 'flow_ended', state: this.state() } };
    if (step !== r.step || node !== r.node) return { status: 409, body: { error: 'flow_stale', state: this.state() } };
    const what = body.do === 'form' ? { do: 'form', submission: 'sub-1' } : body;
    const place = applyFlowAct(this.document, { step: r.node, path: r.path }, what as FlowAct, this.world);
    if (!place) return { status: 409, body: { error: 'flow_stale', state: this.state() } };
    this.done.add(action);
    Object.assign(r, { step: r.step + 1, node: place.step, path: place.path, status: 'active', outcome: null, department: flowDepartment(this.document, { step: place.step, path: place.path }) });
    if (body.do === 'form') {
      this.summary();
      this.row('شماره سفارش: ' + (body.answers as Dict).order, 'visitor', { metadata: { kind: 'form_response', form_id: ORDER_FORM.id } });
    }
    if (place.leads === 'human') {
      if (this.online) {
        this.summary();
        this.row(this.state().blocks.at(-1)!.text, 'visitor');
        Object.assign(r, { status: 'ended', outcome: 'human' });
      } else r.outcome = 'offline';
    }
    if (place.leads === 'finished') Object.assign(r, { status: 'ended', outcome: 'finished' });
    return { body: { state: this.state() } };
  }

  /** The run ended with a ticket (its request named it): what was chosen, as its thread says it; null when it is no run of this flow. */
  ticketed(run: unknown): string | null {
    if (run !== RUN || !this.run || this.run.status === 'ended') return null;
    Object.assign(this.run, { status: 'ended', outcome: 'ticket' });
    return flowSummaryBody(FLOW_WORDS.fa.summary, flowAnswerLines(FLOW, this.document, this.run.path));
  }

  /** `api` of the harness's boot(). */
  answer = (url: string, init?: RequestInit): ApiAnswer | Promise<ApiAnswer> | undefined => {
    const at = url.split('/api/widget/flows/')[1];
    if (!at) return undefined;
    const forced = this.next.shift();
    if (forced && forced !== 'lost') return forced;
    let out: ApiAnswer;
    if (at.startsWith('current')) {
      this.reads += 1;
      out = { body: { state: this.run ? this.state() : null } };
    } else {
      const body = JSON.parse(String(init!.body)) as Dict;
      if (at === 'start') {
        this.starts.push(body);
        // (A flow that finished is not taken up again.)
        if (!this.run || this.run.outcome === 'finished') {
          const place = flowStart(this.document, this.world);
          this.run = { step: 0, node: place.step, path: place.path, status: 'active', outcome: null, department: flowDepartment(this.document, { step: place.step, path: place.path }), cid: null };
        }
        out = { body: { state: this.state() } };
      } else out = this.act(body);
    }
    return forced === 'lost' ? Promise.reject(new Error('lost')) : out;
  };
}
