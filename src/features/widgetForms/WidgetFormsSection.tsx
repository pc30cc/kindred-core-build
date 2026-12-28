/**
 * Widget → Pre-chat form, under the platform's own form settings: the fields
 * a workspace adds to its pre-chat and leave-a-message forms, and the forms
 * its team sends into a chat (docs/visitor-widget/P3A.md §7).
 *
 * It stands beside PrechatSection, not in it: the plan's `advanced_forms`
 * decides here, and what was saved stays readable, can be turned off and
 * deleted without it. With nothing saved and no plan on sale that has it,
 * there is nothing to say.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { ClipboardList, Eye, Info, MessageSquareOff, MessageSquareText, Pencil, Plus, Trash2, type LucideIcon } from 'lucide-react';
import { useTranslation } from '@/i18n';
import { isolateBidi } from '@/lib/bidi';
import { toast } from '@/hooks/use-toast';
import { usePlanAccess } from '@/hooks/useEntitlements';
import { useInboxDepartments } from '@/hooks/useInboxDepartments';
import { useKeysOnSale } from '@/hooks/useKeysOnSale';
import { useWidgetPrechatSettings } from '@/hooks/useWidgetIdentity';
import { useWidgetPlatformPublicSettings } from '@/hooks/useWidgetPlatformSettings';
import { useWidgetSettings } from '@/hooks/useWidgetSettings';
import { useWidgetFormChanges, useWidgetForms } from '@/hooks/useWidgetForms';
import { TranslateLink } from '@/features/contentTranslation/TranslateLink';
import { PlanReadOnlySection } from '@/components/app/widget/PlanReadOnlySection';
import { LoadFailed } from '@/components/inbox/LoadFailed';
import { SkeletonCard } from '@/components/common/Skeletons';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Switch } from '@/components/ui/switch';
import { formErrorCode, type WidgetForm } from '@/lib/widget-forms-api';
import { effectivePrechat, PRECHAT_FIELDS } from '../../../shared/prechatPolicy';
import { ADVANCED_FORMS_KEY, FORM_LIMITS, type FormPlacement } from '../../../shared/widgetForms';
import { FormEditor, type BuiltInField } from './FormEditor';
import { formErrorWords, formWord } from './words';

const ICONS: Record<FormPlacement, LucideIcon> = { prechat: ClipboardList, offline: MessageSquareOff, chat: MessageSquareText };

export function WidgetFormsSection({ workspaceId, language }: { workspaceId: string | undefined; language: string }) {
  const { t, dir } = useTranslation();
  const w = (key: string, params?: Record<string, string | number>) => formWord(t, key, params);
  const plan = usePlanAccess(workspaceId);
  const read = useWidgetForms(workspaceId);
  const { save, remove } = useWidgetFormChanges(workspaceId);
  const { data: prechat } = useWidgetPrechatSettings(workspaceId);
  const { data: platform } = useWidgetPlatformPublicSettings();
  const { data: settings } = useWidgetSettings(workspaceId);
  const { data: teams } = useInboxDepartments(workspaceId);
  const departments = useMemo(() => (teams ?? []).map(({ id, name }) => ({ id, label: name })), [teams]);
  const onSale = useKeysOnSale([ADVANCED_FORMS_KEY]).length > 0;
  const editor = useEditorTarget();
  const [asking, setAsking] = useState<WidgetForm | null>(null);

  const asked = useMemo(() => effectivePrechat(prechat ?? null, {
    name: platform?.prechat_name_policy, email: platform?.prechat_email_policy, phone: platform?.prechat_phone_policy,
  }, { planAllowsForm: plan.feature('widget_prechat_form') }), [prechat, platform, plan]);
  const builtIn: Record<FormPlacement, BuiltInField[] | null> = {
    prechat: PRECHAT_FIELDS.filter((key) => asked[`ask_${key}`]).map((key) => ({ key, required: asked[`require_${key}`] })),
    // Its email is what the reply goes to, where no phone number is asked for instead.
    offline: [
      { key: 'name', required: asked.require_name },
      { key: 'email', required: !asked.ask_phone },
      ...(asked.ask_phone ? [{ key: 'phone' as const, required: false }] : []),
      { key: 'message', required: true },
    ],
    chat: null,
  };

  if (!workspaceId) return null;
  if (!read.data) {
    // Before migration 462 the page works as before; this part says it is on its way.
    if (read.isError) {
      return formErrorCode(read.error) === 'forms_migration_required'
        ? <Updating text={w('updating')} />
        : <LoadFailed title={w('loadFailed')} onRetry={read.refetch} />;
    }
    return <SkeletonCard lines={3} />;
  }

  const { available: allowed, forms } = read.data;
  if (!allowed && !onSale && !forms.length) return null;
  const failed = (err: unknown) => toast({ title: w('errors.title'), description: formErrorWords(t, err), variant: 'destructive' });
  const chat = forms.filter((form) => form.placement === 'chat');
  // Without the plan, only what is there: nothing can be added.
  const shown = (['prechat', 'offline', 'chat'] as const).filter((placement) => allowed || forms.some((form) => form.placement === placement));

  const row = (form: WidgetForm) => {
    const name = isolateBidi(form.placement === 'chat' ? form.name : w(`${form.placement}.name`));
    const toggling = save.isPending && !!save.variables && 'update' in save.variables && save.variables.update.id === form.id;
    return (
      <li key={form.id} data-form={form.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-border/70 p-3">
        <div className="min-w-0 flex-1 basis-40">
          <p dir="auto" className="truncate text-sm font-medium">{form.placement === 'chat' ? form.name : w(`${form.placement}.name`)}</p>
          <div className="text-[11px] text-muted-foreground">
            {form.document.fields.length ? w('list.fields', { count: form.document.fields.length }) : w('list.none')}
            {!form.enabled && <Badge variant="secondary" className="ms-2 text-[10px]">{w('list.off')}</Badge>}
          </div>
        </div>
        {allowed && <TranslateLink kind="widget_form" item={form.id} />}
        <div className="flex items-center gap-1">
          <Switch
            className="me-2" checked={form.enabled} disabled={toggling || (!allowed && !form.enabled)} aria-label={w('list.on', { name })}
            onCheckedChange={(enabled) => save.mutate({ update: form, enabled }, { onError: failed })}
          />
          <Button type="button" variant="outline" size="sm" className="h-11 sm:h-8" aria-label={w(allowed ? 'list.editNamed' : 'list.viewNamed', { name })} onClick={() => editor.show(form.placement, form)}>
            {allowed ? <Pencil className="me-1 h-3.5 w-3.5" aria-hidden /> : <Eye className="me-1 h-3.5 w-3.5" aria-hidden />}{w(allowed ? 'list.edit' : 'list.view')}
          </Button>
          <Button type="button" variant="ghost" size="icon" className="h-11 w-11 sm:h-8 sm:w-8" aria-label={w('list.removeNamed', { name })} onClick={() => setAsking(form)}>
            <Trash2 className="h-4 w-4" />
          </Button>
        </div>
      </li>
    );
  };

  return (
    <div dir={dir} className="space-y-4" data-widget-forms>
      <PlanReadOnlySection featureKey={ADVANCED_FORMS_KEY} allowed={allowed}>{null}</PlanReadOnlySection>
      {!allowed && forms.length > 0 && <p className="text-xs text-muted-foreground">{w('lockedNote')}</p>}

      {shown.map((placement) => {
        const Icon = ICONS[placement];
        const own = placement === 'chat' ? chat : forms.filter((form) => form.placement === placement);
        const full = placement === 'chat' ? chat.length >= FORM_LIMITS.chatForms : own.length > 0;
        return (
          <Card key={placement} className="card-elevated" data-forms={placement}>
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center gap-2 text-base"><Icon className="h-4 w-4 text-primary" aria-hidden />{w(`${placement}.title`)}</CardTitle>
              <CardDescription>{w(`${placement}.description`, { max: FORM_LIMITS.chatForms })}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              {placement === 'prechat' && asked.timing === 'never' && own.length > 0 && (
                <p className="flex items-start gap-2 rounded-lg bg-amber-500/10 p-3 text-xs text-amber-700 dark:text-amber-400"><Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />{w('prechat.never')}</p>
              )}
              {own.length > 0 && <ul className="space-y-2">{own.map(row)}</ul>}
              {placement === 'chat' && !own.length && <p className="text-xs text-muted-foreground">{w('chat.empty')}</p>}
              {allowed && !full && (
                <Button type="button" variant="outline" size="sm" className="h-11 sm:h-9" data-new-form={placement} onClick={() => editor.show(placement, null)}>
                  <Plus className="me-1 h-3.5 w-3.5" aria-hidden />{w(placement === 'chat' ? 'chat.add' : 'list.add')}
                </Button>
              )}
              {allowed && placement === 'chat' && full && <p className="text-[11px] text-muted-foreground">{w('chat.full', { max: FORM_LIMITS.chatForms })}</p>}
            </CardContent>
          </Card>
        );
      })}

      {editor.target && (
        <FormEditor
          key={`${editor.target.placement}:${editor.target.form?.id ?? 'new'}`}
          workspaceId={workspaceId} placement={editor.target.placement} form={editor.target.form}
          builtIn={builtIn[editor.target.placement]} departments={departments}
          attachments={settings?.attachments_enabled === true && plan.feature('widget_attachments')}
          language={language} readOnly={!allowed} onClose={editor.hide}
        />
      )}

      <AlertDialog open={!!asking} onOpenChange={(open) => { if (!open) setAsking(null); }}>
        {asking && (
          <AlertDialogContent dir={dir}>
            <AlertDialogHeader>
              <AlertDialogTitle>{w('remove.title', { name: isolateBidi(asking.placement === 'chat' ? asking.name : w(`${asking.placement}.name`)) })}</AlertDialogTitle>
              <AlertDialogDescription>{w('remove.body')}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{w('remove.cancel')}</AlertDialogCancel>
              <AlertDialogAction
                className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                onClick={() => remove.mutate(asking.id, {
                  onSuccess: () => toast({ title: w('remove.done') }),
                  // Somebody else deleted it first: that is what was asked for.
                  onError: (err) => { if (formErrorCode(err) !== 'form_not_found') failed(err); },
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

/** For whoever opens it: the effect of a list read again never replaces what is being edited. */
function useEditorTarget() {
  const [target, setTarget] = useState<{ placement: FormPlacement; form: WidgetForm | null } | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const show = (placement: FormPlacement, form: WidgetForm | null) => {
    opener.current = document.activeElement as HTMLElement | null;
    setTarget({ placement, form });
  };
  // Opened by a state, not by a trigger of the dialog's: the focus goes back to the button it was opened with.
  useEffect(() => {
    if (!target) requestAnimationFrame(() => opener.current?.isConnected && opener.current.focus());
  }, [target]);
  return { target, show, hide: () => setTarget(null) };
}

function Updating({ text }: { text: string }) {
  return (
    <Card className="card-elevated" data-forms-updating>
      <CardContent className="flex items-start gap-2 p-4 text-sm text-muted-foreground"><Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />{text}</CardContent>
    </Card>
  );
}
