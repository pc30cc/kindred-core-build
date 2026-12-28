/**
 * What a visitor chose in the guided flows, for the operator: where it stands
 * in a conversation's thread, beside the conversation, and on a contact. It
 * stays readable without the plan.
 */
import { Waypoints } from 'lucide-react';
import { useTranslation } from '@/i18n';
import { formatDateTime } from '@/lib/date';
import { cn } from '@/lib/utils';
import { useFlowRuns } from '@/hooks/useWidgetFlows';
import { AiAgentApiError } from '@/lib/ai-agent/client';
import type { FlowRunView, FlowRunsOf } from '@/lib/widget-flows-api';
import { LoadFailed } from '@/components/inbox/LoadFailed';
import { Badge } from '@/components/ui/badge';
import { flowWord } from './words';

type Say = (key: string) => string;

function Lines({ lines }: { lines: FlowRunView['lines'] }) {
  return (
    <dl className="space-y-1.5">
      {lines.map((line, i) => (
        <div key={`${line.step}-${i}`}>
          {line.question && <dt dir="auto" className="text-start text-[11px] text-muted-foreground">{line.question}</dt>}
          <dd dir="auto" data-latin-digits="" className="whitespace-pre-wrap text-start text-xs text-foreground [overflow-wrap:anywhere]">{line.answer}</dd>
        </div>
      ))}
    </dl>
  );
}
const stateOf = (w: Say, run: FlowRunView) => w(run.outcome ? `runs.outcomes.${run.outcome}` : 'runs.active');

/** The thread's one row of a flow: what was chosen, up to now. `body` is the row's own text, shown until the choices are read. */
export function FlowSummaryRow({ workspaceId, conversationId, runId, body, at }: { workspaceId: string | undefined; conversationId: string; runId: string; body: string; at: string }) {
  const { t, dir, locale } = useTranslation();
  const w: Say = (key) => flowWord(t, locale, key);
  const { data } = useFlowRuns(workspaceId, { conversationId });
  const run = data?.find((one) => one.id === runId);
  return (
    <div className="my-3 flex justify-center">
      <section dir={dir} data-flow-summary={runId} aria-label={w('runs.title')} className="w-full max-w-md space-y-2 rounded-xl border border-border/60 bg-muted/30 p-3">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted-foreground">
          <Waypoints className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden />
          <span dir="auto" className="min-w-0 truncate font-semibold text-foreground">{run?.flow_name || w('runs.title')}</span>
          {run && <Badge variant="secondary" className="text-[10px]">{stateOf(w, run)}</Badge>}
          <time dateTime={at} className="ms-auto">{formatDateTime(at, { timeStyle: 'short' }, locale)}</time>
        </div>
        {run?.lines.length ? <Lines lines={run.lines} /> : <p dir="auto" data-latin-digits="" className="whitespace-pre-wrap text-start text-xs [overflow-wrap:anywhere]">{body}</p>}
      </section>
    </div>
  );
}

/** Beside a conversation, or on a contact. Not shown while there is nothing to show. */
export function FlowRunsCard({ workspaceId, refreshToken, className, ...of }: FlowRunsOf & {
  workspaceId: string | undefined;
  /** Read again when this changes: the visitor went on. */
  refreshToken?: string;
  className?: string;
}) {
  const { t, locale } = useTranslation();
  const w: Say = (key) => flowWord(t, locale, key);
  const read = useFlowRuns(workspaceId, 'conversationId' in of ? { conversationId: of.conversationId } : { contactId: of.contactId }, refreshToken);
  // Not this member's to read, or not there before migration 462b: nothing to say.
  const refused = read.error instanceof AiAgentApiError && [403, 404, 409].includes(read.error.status);
  if (!read.data?.length && (!read.isError || refused)) return null;
  return (
    <section data-flow-runs aria-label={w('runs.title')} className={cn('space-y-2 rounded-xl border border-border/40 bg-secondary/20 p-3 text-start', className)}>
      <h3 className="flex items-center gap-1.5 text-xs font-semibold text-foreground"><Waypoints className="h-3.5 w-3.5 text-primary" aria-hidden />{w('runs.title')}</h3>
      {!read.data ? <LoadFailed compact title={w('runs.loadFailed')} onRetry={read.refetch} /> : (
        <ul className="space-y-3">
          {read.data.map((run) => (
            <li key={run.id} data-flow-run={run.id} className="space-y-1.5 border-t border-border/40 pt-2 first:border-0 first:pt-0">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                <p dir="auto" className="min-w-0 truncate text-xs font-medium text-foreground">{run.flow_name}</p>
                <Badge variant="secondary" className="text-[10px]">{stateOf(w, run)}</Badge>
                <time dateTime={run.updated_at} className="ms-auto text-[11px] text-muted-foreground">{formatDateTime(run.updated_at, { dateStyle: 'medium', timeStyle: 'short' }, locale)}</time>
              </div>
              {run.lines.length ? <Lines lines={run.lines} /> : <p className="text-[11px] text-muted-foreground">{w('runs.empty')}</p>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
