/** In the editor: where visitors come into this flow, and the way to the pages where that is set. */
import { MousePointerClick } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useWorkspacePath } from '@/hooks/useWorkspace';
import { startWords, type FlowStart } from './flowStarts';
import type { FlowWords } from './words';

export function FlowStartsNote({ w, starts }: { w: FlowWords; starts: readonly FlowStart[] }) {
  const wsPath = useWorkspacePath();
  const to = (tab: string, label: string) => (
    <Link
      to={wsPath(`/widget?tab=${tab}`)} className="font-medium text-primary underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >{label}</Link>
  );
  return (
    <section aria-label={w('starts.title')} data-flow-starts className="space-y-1.5 rounded-lg border border-border/70 bg-muted/30 p-3 text-xs">
      <p className="flex items-center gap-1.5 font-medium"><MousePointerClick className="h-3.5 w-3.5 text-muted-foreground" aria-hidden />{w('starts.title')}</p>
      {starts.length
        ? <ul className="list-disc space-y-0.5 ps-5">{starts.map((start, i) => <li key={i}>{startWords(w, start)}</li>)}</ul>
        : <p className="leading-relaxed text-muted-foreground">{w('starts.none')}</p>}
      <p className="flex flex-wrap gap-x-4 gap-y-1">{to('appearance', w('starts.toAppearance'))}{to('smart', w('starts.toSmart'))}</p>
    </section>
  );
}
