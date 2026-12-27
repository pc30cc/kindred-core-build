/**
 * Widget → Guided flows: the workspace's flows, what visitors get of each,
 * and the way into the editor (docs/visitor-widget/P3B.md §7). Without the
 * plan's `visitor_flows` everything stays readable, pausable and deletable.
 */
import { useEffect, useRef, useState } from 'react';
import { Copy, Eye, Info, Pause, Pencil, Play, Plus, Trash2, Waypoints } from 'lucide-react';
import { useTranslation } from '@/i18n';
import { isolateBidi } from '@/lib/bidi';
import { toast } from '@/hooks/use-toast';
import { useWidgetFlow, useWidgetFlowChanges, useWidgetFlows, type FlowChange } from '@/hooks/useWidgetFlows';
import { TranslateLink } from '@/features/contentTranslation/TranslateLink';
import { PlanReadOnlySection } from '@/components/app/widget/PlanReadOnlySection';
import { LoadFailed } from '@/components/inbox/LoadFailed';
import { SkeletonCard, SkeletonForm } from '@/components/common/Skeletons';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { flowErrorCode, refusedIssues, type FlowDetail, type FlowSummary } from '@/lib/widget-flows-api';
import { FLOW_LIMITS } from '../../../shared/widgetFlows';
import { VISITOR_FLOWS_KEY } from '../../../shared/visitorWidgetPlanKeys';
import { FlowEditor, type FlowEditorProps } from './FlowEditor';
import { FLOW_EXAMPLES, exampleFlow, type FlowExample } from './flowTemplates';
import { startWords, useFlowStarts } from './flowStarts';
import { flowErrorWords, flowWord, problemWords } from './words';

type Target = { id: string; flow: FlowDetail | null };

export function WidgetFlowsSection({ workspaceId, languages, language }: { workspaceId: string | undefined; languages: readonly string[]; language: string }) {
  const { t, dir, locale } = useTranslation();
  const w = (key: string, params?: Record<string, string | number>) => flowWord(t, locale, key, params);
  const read = useWidgetFlows(workspaceId);
  const starts = useFlowStarts(workspaceId);
  const { change, remove } = useWidgetFlowChanges(workspaceId);
  const editor = useEditorTarget();
  const [asking, setAsking] = useState<FlowSummary | null>(null);

  if (!workspaceId) return null;
  if (!read.data) {
    return read.isError && flowErrorCode(read.error) !== 'flows_migration_required'
      ? <LoadFailed title={w('loadFailed')} onRetry={read.refetch} />
      : read.isError ? <Updating text={w('updating')} /> : <SkeletonCard lines={3} />;
  }
  const { available, planned, limit, flows } = read.data;
  // Before migration 462b the page works as before; this part says it is on its way.
  if (!available) return <Updating text={w('updating')} />;

  const failed = (err: unknown) => {
    // The version that would go live leans on something that is gone: which one says what to do.
    const missing = flowErrorCode(err) === 'flow_not_publishable' ? refusedIssues(err)?.[0] : undefined;
    toast({ title: w('errors.title'), description: missing ? problemWords(w, missing.problem) : flowErrorWords(t, w, err), variant: 'destructive' });
  };
  const run = (what: FlowChange, done?: string, then?: (flow: FlowDetail) => void) => change.mutate(what, {
    onSuccess: (flow) => {
      if (done) toast({ title: w(done) });
      then?.(flow);
    },
    onError: failed,
  });
  const busy = (flow: FlowSummary) => change.isPending && !!change.variables && 'id' in change.variables && change.variables.id === flow.id;
  // Made at once, so what is uploaded for it has its flow; it is a draft nobody sees.
  const create = (example: FlowExample | null) => run(
    { do: 'create', ...(example ? exampleFlow(example, w) : { name: w('create.button') }) }, undefined, (flow) => editor.show(flow.id, flow),
  );
  const full = flows.length >= limit;
  const creating = change.isPending && change.variables?.do === 'create';

  const row = (flow: FlowSummary) => {
    const name = isolateBidi(flow.name);
    const act = (key: string) => w('list.named', { action: w(`list.${key}`), name });
    return (
      <li key={flow.id} data-flow={flow.id} data-flow-status={flow.status} className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-border/70 p-3">
        <div className="min-w-0 flex-1 basis-48">
          <p dir="auto" className="truncate text-start text-sm font-medium">{flow.name}</p>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted-foreground">
            <Badge variant={flow.status === 'live' && planned ? 'default' : 'secondary'} className="text-[10px]">{w(`status.${flow.status}`)}</Badge>
            <span>{w('list.steps', { count: flow.steps })}</span>
            {flow.changed && flow.live_revision !== null && <span>{w('list.changed')}</span>}
          </div>
        </div>
        {planned && <TranslateLink kind="widget_flow" item={flow.id} />}
        <div className="flex flex-wrap items-center gap-1">
          <Button type="button" variant="outline" size="sm" className="h-11 sm:h-8" aria-label={act(planned ? 'edit' : 'view')} onClick={() => editor.show(flow.id, null)}>
            {planned ? <Pencil className="me-1 h-3.5 w-3.5" aria-hidden /> : <Eye className="me-1 h-3.5 w-3.5" aria-hidden />}{w(planned ? 'list.edit' : 'list.view')}
          </Button>
          {(flow.status === 'live' || (planned && flow.status === 'paused')) && (
            <Button
              type="button" variant="ghost" size="sm" className="h-11 sm:h-8" disabled={busy(flow)} aria-label={act(flow.status === 'live' ? 'pause' : 'resume')}
              onClick={() => (flow.status === 'live' ? run({ do: 'pause', id: flow.id }, 'done.paused') : run({ do: 'resume', id: flow.id }, 'done.resumed'))}
            >
              {flow.status === 'live' ? <Pause className="me-1 h-3.5 w-3.5" aria-hidden /> : <Play className="me-1 h-3.5 w-3.5" aria-hidden />}{w(flow.status === 'live' ? 'list.pause' : 'list.resume')}
            </Button>
          )}
          {planned && (
            <Button
              type="button" variant="ghost" size="icon" className="h-11 w-11 sm:h-8 sm:w-8" disabled={full || busy(flow)} aria-label={act('duplicate')} title={w('list.duplicate')}
              onClick={() => run({ do: 'duplicate', id: flow.id, name: copyName(w, flow.name) }, 'done.duplicated')}
            >
              <Copy className="h-4 w-4" />
            </Button>
          )}
          <Button type="button" variant="ghost" size="icon" className="h-11 w-11 sm:h-8 sm:w-8" aria-label={act('remove')} title={w('list.remove')} onClick={() => setAsking(flow)}><Trash2 className="h-4 w-4" /></Button>
        </div>
      </li>
    );
  };
  const used = asking ? starts?.get(asking.id) ?? [] : [];

  return (
    <div dir={dir} className="space-y-4" data-widget-flows>
      <PlanReadOnlySection featureKey={VISITOR_FLOWS_KEY} allowed={planned}>{null}</PlanReadOnlySection>
      {(planned || flows.length > 0) && (
        <Card className="card-elevated">
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-base"><Waypoints className="h-4 w-4 text-primary" aria-hidden />{w('title')}</CardTitle>
            <CardDescription>{planned ? w('description', { max: limit }) : w('lockedNote')}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {flows.length > 0 ? <ul aria-label={w('list.label')} className="space-y-2">{flows.map(row)}</ul> : <p className="text-xs text-muted-foreground">{w('list.empty')}</p>}
            {planned && (full ? <p className="text-[11px] text-muted-foreground">{w('full', { max: limit })}</p> : (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button type="button" size="sm" className="h-11 sm:h-9" data-new-flow disabled={creating}>
                    <Plus className="me-1 h-3.5 w-3.5" aria-hidden />{w('create.button')}
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start" className="w-72">
                  {FLOW_EXAMPLES.map((example) => <NewItem key={example} id={example} name={w(`examples.${example}.name`)} hint={w(`create.${example}Hint`)} onSelect={() => create(example)} />)}
                  <NewItem id="blank" name={w('create.blank')} hint={w('create.blankHint')} onSelect={() => create(null)} />
                </DropdownMenuContent>
              </DropdownMenu>
            ))}
          </CardContent>
        </Card>
      )}

      {editor.target && (
        <OpenFlow
          key={editor.target.id} target={editor.target} workspaceId={workspaceId} starts={starts && (starts.get(editor.target.id) ?? [])}
          languages={languages} language={language} readOnly={!planned} onClose={editor.hide}
        />
      )}

      <AlertDialog open={!!asking} onOpenChange={(open) => { if (!open) setAsking(null); }}>
        {asking && (
          <AlertDialogContent dir={dir}>
            <AlertDialogHeader>
              <AlertDialogTitle>{w('remove.title', { name: isolateBidi(asking.name) })}</AlertDialogTitle>
              <AlertDialogDescription>
                {used.length > 0 && <>{w('remove.used', { places: used.map((one) => startWords(w, one)).join(locale === 'fa' ? '، ' : ', ') })}{' '}</>}{w('remove.body')}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{w('remove.cancel')}</AlertDialogCancel>
              <AlertDialogAction
                className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                onClick={() => remove.mutate(asking.id, {
                  onSuccess: () => toast({ title: w('done.removed') }),
                  // Somebody else deleted it first: that is what was asked for.
                  onError: (err) => { if (flowErrorCode(err) !== 'flow_not_found') failed(err); },
                })}
              >
                {w('remove.confirm')}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        )}
      </AlertDialog>
    </div>
  );
}

/** Within a name's length, whatever the original's. */
function copyName(w: (key: string, params?: Record<string, string>) => string, name: string): string {
  const letters = [...name];
  const spare = FLOW_LIMITS.name - [...w('list.copyName', { name: '' })].length;
  return w('list.copyName', { name: letters.slice(0, spare).join('') });
}

function NewItem({ id, name, hint, onSelect }: { id: string; name: string; hint: string; onSelect: () => void }) {
  return (
    <DropdownMenuItem data-new-flow-kind={id} onSelect={onSelect}>
      <span className="min-w-0">{name}<span className="block text-[11px] text-muted-foreground">{hint}</span></span>
    </DropdownMenuItem>
  );
}

/** The editor once its flow is read: a list holds no draft. */
function OpenFlow({ target, ...editor }: { target: Target } & Omit<FlowEditorProps, 'flow'>) {
  const { t, dir, locale } = useTranslation();
  const w = (key: string) => flowWord(t, locale, key);
  const read = useWidgetFlow(editor.workspaceId, target.flow ? null : target.id);
  const flow = target.flow ?? read.data;
  if (flow) return <FlowEditor {...editor} flow={flow} />;
  return (
    <Dialog open onOpenChange={(open) => { if (!open) editor.onClose(); }}>
      <DialogContent dir={dir} className="max-w-2xl">
        <DialogHeader className="text-start sm:text-start">
          <DialogTitle className="text-base">{w(editor.readOnly ? 'editor.viewTitle' : 'editor.title')}</DialogTitle>
          <DialogDescription className="text-xs">{w('editor.description')}</DialogDescription>
        </DialogHeader>
        {read.isError
          ? flowErrorCode(read.error) === 'flow_not_found' ? <p role="alert" className="text-sm">{w('errors.flow_not_found')}</p> : <LoadFailed compact title={w('loadFailed')} onRetry={read.refetch} />
          : <SkeletonForm />}
      </DialogContent>
    </Dialog>
  );
}

/** For whoever opens it: a list read again never replaces what is being edited. */
function useEditorTarget() {
  const [target, setTarget] = useState<Target | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const show = (id: string, flow: FlowDetail | null) => {
    opener.current = document.activeElement as HTMLElement | null;
    setTarget({ id, flow });
  };
  // Opened by a state, not by a trigger of the dialog's: the focus goes back to the button it was opened with.
  useEffect(() => {
    if (!target) requestAnimationFrame(() => opener.current?.isConnected && opener.current.focus());
  }, [target]);
  return { target, show, hide: () => setTarget(null) };
}

function Updating({ text }: { text: string }) {
  return (
    <Card className="card-elevated" data-flows-updating>
      <CardContent className="flex items-start gap-2 p-4 text-sm text-muted-foreground"><Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />{text}</CardContent>
    </Card>
  );
}
