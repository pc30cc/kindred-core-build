import { useEffect, useState } from 'react';
import { useCurrentWorkspace } from '@/hooks/useWorkspace';
import { useOneAtATime } from '@/hooks/useOneAtATime';
import { useTranslation, type TranslationKey } from '@/i18n';
import { aiAgentApi, type MessageTriggerRecord, type MessageTriggerEvent, type MessageTriggerAction } from '@/lib/ai-agent-api';
import { AiPageHeader } from '@/components/ai-agent/AiPageHeader';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Badge } from '@/components/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { toast } from '@/hooks/use-toast';
import { Bell, Plus, Pencil, Trash2, Loader2, Beaker } from 'lucide-react';
import { apiErrorCode } from './apiErrorCode';

// Follow-up 9G.1 — `live` truthfully reflects the current runtime engine,
// not the DB CHECK constraint / API zod enum / UI, which accept ALL 8
// events and 6 actions for backward-compatible persistence. Only 4 events
// are ever actually passed to evaluateMessageTriggers() by the live engine
// (server/services/ai-agent/engine/automationStage.ts for the first 3,
// engine/helpers.ts for ai_no_answer) and only 2 actions have a real
// executor branch (server/services/ai-agent/runtime/actionExecutor.ts).
// conversation_started isn't even part of triggerRuntime.ts's
// TriggerEventType union — it can never match, by construction.
// `label` is a translation key, read at render; `value` is what is stored.
const EVENTS: { value: MessageTriggerEvent; label: TranslationKey; live: boolean }[] = [
  { value: 'visitor_first_message', label: 'aiAgent.triggers.event.visitor_first_message', live: true },
  { value: 'topic_detected', label: 'aiAgent.triggers.event.topic_detected', live: true },
  { value: 'human_requested', label: 'aiAgent.triggers.event.human_requested', live: true },
  { value: 'ai_no_answer', label: 'aiAgent.triggers.event.ai_no_answer', live: true },
  { value: 'conversation_started', label: 'aiAgent.triggers.event.conversation_started', live: false },
  { value: 'after_prechat', label: 'aiAgent.triggers.event.after_prechat', live: false },
  { value: 'no_operator_online', label: 'aiAgent.triggers.event.no_operator_online', live: false },
  { value: 'business_hours_closed', label: 'aiAgent.triggers.event.business_hours_closed', live: false },
];
const ACTIONS: { value: MessageTriggerAction; label: TranslationKey; live: boolean }[] = [
  { value: 'send_message', label: 'aiAgent.triggers.action.send_message', live: true },
  { value: 'handoff', label: 'aiAgent.triggers.action.handoff', live: true },
  { value: 'start_workflow', label: 'aiAgent.triggers.action.start_workflow', live: false },
  { value: 'assign', label: 'aiAgent.triggers.action.assign', live: false },
  { value: 'tag', label: 'aiAgent.triggers.action.tag', live: false },
  { value: 'internal_note', label: 'aiAgent.triggers.action.internal_note', live: false },
];
const LIVE_DEFAULT_EVENT: MessageTriggerEvent = 'visitor_first_message';

/** What was thrown, for a toast's description (undefined when it has no message). */
const messageOf = (e: unknown) => (e as { message?: string } | null | undefined)?.message;

export default function MessageTriggersPage() {
  const { t } = useTranslation();
  const wsId = useCurrentWorkspace()?.id;
  const [items, setItems] = useState<MessageTriggerRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<MessageTriggerRecord | null>(null);

  async function refresh() {
    if (!wsId) return;
    setLoading(true);
    try { setItems((await aiAgentApi.listMessageTriggers(wsId)).items || []); }
    catch (e) { toast({ title: t('aiAgent.triggers.toast.loadFailed'), description: messageOf(e), variant: 'destructive' }); }
    finally { setLoading(false); }
  }
  // Loads once per workspace; refresh only reads wsId.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { refresh(); }, [wsId]);

  async function toggle(rule: MessageTriggerRecord) {
    try {
      await aiAgentApi.updateMessageTrigger(rule.id, { enabled: !rule.enabled });
      setItems((it) => it.map((x) => x.id === rule.id ? { ...x, enabled: !rule.enabled } : x));
    } catch (e) {
      const description = apiErrorCode(e) === 'message_required' ? t('aiAgent.triggers.toast.messageRequired') : messageOf(e);
      toast({ title: t('aiAgent.triggers.toast.updateFailed'), description, variant: 'destructive' });
    }
  }
  async function remove(rule: MessageTriggerRecord) {
    if (!confirm(t('aiAgent.triggers.deleteConfirm', { name: rule.name }))) return;
    try { await aiAgentApi.deleteMessageTrigger(rule.id); setItems((it) => it.filter((x) => x.id !== rule.id)); }
    catch (e) { toast({ title: t('aiAgent.triggers.toast.deleteFailed'), description: messageOf(e), variant: 'destructive' }); }
  }
  async function test(rule: MessageTriggerRecord) {
    try {
      const r = await aiAgentApi.testMessageTrigger(rule.id);
      const live = r.eventRuntimeEnabled && r.actionRuntimeEnabled;
      toast({
        title: t('aiAgent.triggers.toast.dryRun'),
        // Both run, yet the rule does not: it has no message to send.
        description: live ? t(r.runtimeExecutionEnabled ? 'aiAgent.triggers.toast.dryRunLive' : 'aiAgent.triggers.toast.dryRunNoMessage')
          : r.actionRuntimeEnabled ? t('aiAgent.triggers.toast.dryRunEvent')
            : r.eventRuntimeEnabled ? t('aiAgent.triggers.toast.dryRunAction')
              : t('aiAgent.triggers.toast.dryRunNeither'),
      });
    } catch (e) { toast({ title: t('aiAgent.triggers.toast.testFailed'), description: messageOf(e), variant: 'destructive' }); }
  }

  if (!wsId) return null;

  return (
    <div className="space-y-6">
      <AiPageHeader
        icon={Bell}
        accent="emerald"
        title={t('aiAgent.triggers.title')}
        subtitle={t('aiAgent.triggers.subtitle')}
        actions={
          <Button onClick={() => { setEditing(null); setDialogOpen(true); }}>
            <Plus className="h-4 w-4 me-1.5" /> {t('aiAgent.triggers.newTrigger')}
          </Button>
        }
      />

      {loading ? (
        <div className="flex justify-center py-10"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
      ) : items.length === 0 ? (
        <Card>
          <CardContent className="p-8 text-center space-y-4">
            <div className="mx-auto h-14 w-14 rounded-full bg-primary/10 text-primary flex items-center justify-center">
              <Bell className="h-7 w-7" />
            </div>
            <div>
              <h2 className="text-lg font-medium">{t('aiAgent.triggers.emptyTitle')}</h2>
              <p className="text-sm text-muted-foreground max-w-md mx-auto mt-1">
                {t('aiAgent.triggers.emptyDescription')}
              </p>
            </div>
            <Button onClick={() => { setEditing(null); setDialogOpen(true); }}>
              <Plus className="h-4 w-4 me-1.5" /> {t('aiAgent.triggers.newTrigger')}
            </Button>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-2">
          {items.map((rule) => {
            // Follow-up 9G.1 — enabled=true (a DB/persistence flag) does not
            // imply runtime-capable=true. A rule using a not-live event or a
            // planned action must never be visually presented as if it were
            // actually firing, no matter its enabled state.
            const eventLive = EVENTS.find((e) => e.value === rule.event_type)?.live ?? false;
            const actionLive = ACTIONS.find((a) => a.value === rule.action_type)?.live ?? false;
            const runtimeCapable = eventLive && actionLive;
            const eventLabel = EVENTS.find((e) => e.value === rule.event_type)?.label;
            const actionLabel = ACTIONS.find((a) => a.value === rule.action_type)?.label;
            return (
            <Card key={rule.id} className={rule.enabled ? '' : 'opacity-70'}>
              <CardContent className="p-4 flex items-start gap-4">
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-medium text-sm">{rule.name}</span>
                    <Badge variant="outline" className="text-[10px]">{eventLabel ? t(eventLabel) : rule.event_type}</Badge>
                    <Badge variant="secondary" className="text-[10px]">{t('aiAgent.triggers.actionBadge', { action: actionLabel ? t(actionLabel) : rule.action_type })}</Badge>
                    {rule.delay_seconds > 0 && (
                      <span className="text-[11px] text-muted-foreground">{t('aiAgent.triggers.delayNotEnforced', { seconds: rule.delay_seconds })}</span>
                    )}
                    {!rule.enabled && <Badge variant="outline" className="text-[10px]">{t('aiAgent.triggers.disabled')}</Badge>}
                    {!runtimeCapable && (
                      <Badge variant="outline" className="text-[10px] text-amber-600 dark:text-amber-400 border-amber-600/40">
                        {t('aiAgent.triggers.notRuntimeCapable')}
                      </Badge>
                    )}
                  </div>
                  {rule.description && <p className="text-xs text-muted-foreground mt-1">{rule.description}</p>}
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <Switch checked={rule.enabled} onCheckedChange={() => toggle(rule)} aria-label={t('aiAgent.triggers.enabled')} />
                  <Button variant="ghost" size="icon" onClick={() => test(rule)} title={t('aiAgent.triggers.dryRun')}><Beaker className="h-4 w-4" /></Button>
                  <Button variant="ghost" size="icon" onClick={() => { setEditing(rule); setDialogOpen(true); }} title={t('aiAgent.triggers.edit')}><Pencil className="h-4 w-4" /></Button>
                  <Button variant="ghost" size="icon" onClick={() => remove(rule)} title={t('aiAgent.triggers.remove')}><Trash2 className="h-4 w-4 text-destructive" /></Button>
                </div>
              </CardContent>
            </Card>
            );
          })}
        </div>
      )}

      <TriggerDialog
        open={dialogOpen} onOpenChange={setDialogOpen}
        editing={editing} workspaceId={wsId}
        onSaved={() => { setDialogOpen(false); refresh(); }} />
    </div>
  );
}

function TriggerDialog({ open, onOpenChange, editing, workspaceId, onSaved }: {
  open: boolean; onOpenChange: (b: boolean) => void;
  editing: MessageTriggerRecord | null; workspaceId: string; onSaved: () => void;
}) {
  const { t } = useTranslation();
  const [form, setForm] = useState({
    name: '', description: '',
    event_type: LIVE_DEFAULT_EVENT,
    action_type: 'send_message' as MessageTriggerAction,
    message: '', continueAi: true, delay_seconds: 0, enabled: false,
  });
  const { busy: saving, run } = useOneAtATime();

  useEffect(() => {
    if (editing) {
      setForm({
        name: editing.name, description: editing.description || '',
        event_type: editing.event_type, action_type: editing.action_type,
        message: String(editing.action_json?.message || ''),
        // A stored message without the field stops the AI (triggerRuntime.ts),
        // and the form says so; only a message written from now on starts on.
        continueAi: editing.action_type !== 'send_message' || editing.action_json?.continue_ai === true,
        delay_seconds: editing.delay_seconds, enabled: editing.enabled,
      });
    } else {
      setForm({ name: '', description: '', event_type: LIVE_DEFAULT_EVENT, action_type: 'send_message', message: '', continueAi: true, delay_seconds: 0, enabled: false });
    }
  }, [editing, open]);

  async function save() {
    if (!form.name.trim()) { toast({ title: t('aiAgent.triggers.toast.nameRequired'), variant: 'destructive' }); return; }
    if (form.action_type === 'send_message' && !form.message.trim()) { toast({ title: t('aiAgent.triggers.toast.messageRequired'), variant: 'destructive' }); return; }
    try {
      // action_json round-trip: send_message always reflects the live
      // Message field (the only editable payload this dialog exposes for
      // it). For any other action_type — none of which have an editable
      // payload field here — a brand-new rule or one whose action_type was
      // just changed gets a clean {}; an EXISTING row whose action_type is
      // unchanged preserves its persisted action_json exactly (e.g. a
      // legacy start_workflow row's workflow_id), instead of silently
      // wiping it on every unrelated save (Follow-up 9G.1).
      const actionChanged = editing ? form.action_type !== editing.action_type : false;
      let action_json: Record<string, unknown>;
      if (form.action_type === 'send_message') {
        action_json = { message: form.message, continue_ai: form.continueAi };
      } else if (!editing || actionChanged) {
        action_json = {};
      } else {
        action_json = (editing.action_json as Record<string, unknown>) || {};
      }
      const payload = {
        name: form.name.trim(),
        description: form.description.trim() || null,
        event_type: form.event_type,
        action_type: form.action_type,
        action_json,
        delay_seconds: Number(form.delay_seconds) || 0,
        enabled: form.enabled,
      };
      if (editing) await aiAgentApi.updateMessageTrigger(editing.id, payload);
      else await aiAgentApi.createMessageTrigger({ workspaceId, ...payload });
      onSaved();
    } catch (e) { toast({ title: t('aiAgent.triggers.toast.saveFailed'), description: messageOf(e), variant: 'destructive' }); }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader><DialogTitle>{editing ? t('aiAgent.triggers.dialog.editTitle') : t('aiAgent.triggers.newTrigger')}</DialogTitle></DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label>{t('aiAgent.triggers.dialog.name')}</Label>
            <Input value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} placeholder={t('aiAgent.triggers.dialog.namePlaceholder')} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label>{t('aiAgent.triggers.dialog.event')}</Label>
              <Select value={form.event_type} onValueChange={(v) => setForm((f) => ({ ...f, event_type: v as MessageTriggerEvent }))}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {EVENTS.map((e) => (
                    <SelectItem key={e.value} value={e.value} disabled={!e.live}>
                      {e.live ? t(e.label) : t('aiAgent.triggers.dialog.comingSoonOption', { label: t(e.label) })}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {!EVENTS.find((e) => e.value === form.event_type)?.live && (
                <p className="text-xs text-muted-foreground">
                  {t('aiAgent.triggers.dialog.eventNotLive')}
                </p>
              )}
            </div>
            <div className="space-y-1.5">
              <Label>{t('aiAgent.triggers.dialog.action')}</Label>
              <Select value={form.action_type} onValueChange={(v) => setForm((f) => ({ ...f, action_type: v as MessageTriggerAction }))}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {ACTIONS.map((a) => (
                    <SelectItem key={a.value} value={a.value} disabled={!a.live}>
                      {a.live ? t(a.label) : t('aiAgent.triggers.dialog.comingSoonOption', { label: t(a.label) })}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {!ACTIONS.find((a) => a.value === form.action_type)?.live && (
                <p className="text-xs text-muted-foreground">
                  {t('aiAgent.triggers.dialog.actionNotLive')}
                </p>
              )}
            </div>
          </div>
          {form.action_type === 'send_message' && (
            <div className="space-y-1.5">
              <Label>{t('aiAgent.triggers.dialog.message')}</Label>
              <Textarea rows={3} value={form.message} onChange={(e) => setForm((f) => ({ ...f, message: e.target.value }))}
                placeholder={t('aiAgent.triggers.dialog.messagePlaceholder')} />
              {/* After "the AI could not answer" there is no answer left to give. */}
              {form.event_type !== 'ai_no_answer' && (
                <div className="flex items-start gap-3 pt-1.5">
                  <Switch id="trigger-continue-ai" checked={form.continueAi} onCheckedChange={(b) => setForm((f) => ({ ...f, continueAi: b }))} aria-describedby="trigger-continue-ai-hint" />
                  <div className="space-y-0.5">
                    <Label htmlFor="trigger-continue-ai">{t('aiAgent.triggers.dialog.continueAi')}</Label>
                    <p id="trigger-continue-ai-hint" className="text-xs text-muted-foreground">{t('aiAgent.triggers.dialog.continueAiHint')}</p>
                  </div>
                </div>
              )}
            </div>
          )}
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="trigger-delay">{t('aiAgent.triggers.dialog.delay')}</Label>
              <Input id="trigger-delay" type="number" min={0} max={86400} value={form.delay_seconds} disabled
                onChange={(e) => setForm((f) => ({ ...f, delay_seconds: parseInt(e.target.value || '0', 10) }))} />
              <p className="text-xs text-muted-foreground">
                {t('aiAgent.triggers.dialog.delayHint')}
              </p>
            </div>
            <div className="flex items-end gap-2 pb-1">
              <Switch checked={form.enabled} onCheckedChange={(b) => setForm((f) => ({ ...f, enabled: b }))} aria-label={t('aiAgent.triggers.dialog.enabled')} />
              <span className="text-sm">{t('aiAgent.triggers.dialog.enabled')}</span>
            </div>
          </div>
          <div className="space-y-1.5">
            <Label>{t('aiAgent.triggers.dialog.description')}</Label>
            <Input value={form.description} onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))} placeholder={t('aiAgent.triggers.dialog.descriptionPlaceholder')} />
          </div>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>{t('aiAgent.triggers.dialog.cancel')}</Button>
          <Button onClick={() => run(save)} disabled={saving}>
            {saving && <Loader2 className="h-4 w-4 me-1.5 animate-spin" />}
            {editing ? t('aiAgent.triggers.dialog.saveChanges') : t('aiAgent.triggers.dialog.create')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
