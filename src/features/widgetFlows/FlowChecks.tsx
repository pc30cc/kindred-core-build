/** What keeps the flow from being published and what is worth a look: always counted, each a button that opens the step it is about. */
import { useId } from 'react';
import { CircleAlert, CircleCheck, TriangleAlert } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { FlowDraftIssue } from '@/lib/widget-flows-api';
import type { FlowDocument } from '../../../shared/widgetFlows';
import { problemWords, type FlowWords } from './words';

export function FlowChecks({ w, doc, problems, warnings, open, onOpen, onJump }: {
  w: FlowWords;
  doc: FlowDocument;
  problems: readonly FlowDraftIssue[];
  warnings: readonly FlowDraftIssue[];
  open: boolean;
  onOpen: (open: boolean) => void;
  onJump: (issue: FlowDraftIssue) => void;
}) {
  const id = useId();
  const any = problems.length + warnings.length > 0;
  const list = (issues: readonly FlowDraftIssue[], kind: 'problem' | 'warning') => {
    const Icon = kind === 'problem' ? CircleAlert : TriangleAlert;
    return issues.map((issue, i) => {
      const n = doc.steps.findIndex((s) => s.id === issue.step) + 1;
      const text = problemWords(w, issue.problem);
      return (
        <li key={`${kind}-${i}`}>
          <button
            type="button" data-flow-issue={issue.problem} onClick={() => onJump(issue)}
            className="flex min-h-11 w-full items-start gap-2 rounded-md px-2 py-1.5 text-start hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-8"
          >
            <Icon className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${kind === 'problem' ? 'text-destructive' : 'text-warning'}`} aria-hidden />
            <span>{n ? w('checks.ofStep', { n, text }) : text}</span>
          </button>
        </li>
      );
    });
  };
  return (
    <section data-flow-checks className="rounded-lg border border-border/70 p-2 text-xs">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <p role="status" className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1 ps-2">
          {problems.length > 0
            ? <span className="flex items-center gap-1.5 text-destructive"><CircleAlert className="h-3.5 w-3.5" aria-hidden />{w('checks.problems', { count: problems.length })}</span>
            : <span className="flex items-center gap-1.5"><CircleCheck className="h-3.5 w-3.5 text-success" aria-hidden />{w('checks.ready')}</span>}
          {warnings.length > 0 && <span className="flex items-center gap-1.5"><TriangleAlert className="h-3.5 w-3.5 text-warning" aria-hidden />{w('checks.warnings', { count: warnings.length })}</span>}
        </p>
        {any && <Button type="button" variant="ghost" size="sm" className="h-11 text-xs sm:h-8" aria-expanded={open} aria-controls={`${id}-list`} onClick={() => onOpen(!open)}>{w(open ? 'checks.hide' : 'checks.show')}</Button>}
      </div>
      {any && open && <ul id={`${id}-list`} className="mt-1 max-h-56 overflow-y-auto border-t border-border/70 pt-1">{list(problems, 'problem')}{list(warnings, 'warning')}</ul>}
    </section>
  );
}
