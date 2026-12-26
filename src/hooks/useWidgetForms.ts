/**
 * The workspace's own forms (Widget → Pre-chat form, the Inbox's "Send a
 * form") and what visitors answered (the answers card).
 */
import { useMemo } from 'react';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AiAgentApiError } from '@/lib/ai-agent/client';
import { contentTranslationsKey } from '@/lib/content-translations-api';
import { SUBMISSIONS_PAGE, widgetFormsApi, type SubmissionsOf, type WidgetForm, type WidgetFormsList } from '@/lib/widget-forms-api';
import type { FormDocument, FormPlacement } from '../../shared/widgetForms';

export const widgetFormsKey = (workspaceId: string | undefined) => ['widget-forms', workspaceId] as const;
export const formSubmissionsKey = (workspaceId: string | undefined) => ['widget-form-submissions', workspaceId] as const;

/** A refusal is an answer: asking again gives the same one. */
const retry = (failures: number, err: unknown) => failures < 2 && !(err instanceof AiAgentApiError && err.status >= 400 && err.status < 500);

export function useWidgetForms(workspaceId: string | undefined, options: { enabled?: boolean; staleTime?: number } = {}) {
  return useQuery({
    queryKey: widgetFormsKey(workspaceId),
    queryFn: ({ signal }) => widgetFormsApi.list(workspaceId!, signal),
    enabled: !!workspaceId && options.enabled !== false,
    staleTime: options.staleTime ?? 0,
    retry,
  });
}

export type FormChange =
  | { create: { placement: FormPlacement; name: string; document: FormDocument } }
  | { update: Pick<WidgetForm, 'id' | 'revision'>; name?: string; enabled?: boolean; document?: FormDocument };

/** Every change of a form is a button of the page: nothing here saves by itself. */
export function useWidgetFormChanges(workspaceId: string | undefined) {
  const qc = useQueryClient();
  const reread = () => {
    void qc.invalidateQueries({ queryKey: widgetFormsKey(workspaceId) });
    // Its texts are the workspace's to translate.
    void qc.invalidateQueries({ queryKey: contentTranslationsKey(workspaceId) });
  };
  const show = (change: (forms: WidgetForm[]) => WidgetForm[]) =>
    qc.setQueryData<WidgetFormsList>(widgetFormsKey(workspaceId), (now) => now && { ...now, forms: change(now.forms) });

  const save = useMutation({
    mutationFn: (change: FormChange) => {
      if ('create' in change) return widgetFormsApi.create(workspaceId!, { ...change.create, enabled: true });
      const { update, ...fields } = change;
      return widgetFormsApi.update(workspaceId!, update.id, { expected_revision: update.revision, ...fields });
    },
    onSuccess: (form) => show((forms) => (forms.some((f) => f.id === form.id) ? forms.map((f) => (f.id === form.id ? form : f)) : [...forms, form])),
    // After a refusal too: another person's change, or the form that is there already.
    onSettled: reread,
  });
  const remove = useMutation({
    mutationFn: (id: string) => widgetFormsApi.remove(workspaceId!, id),
    onSuccess: (_ok, id) => show((forms) => forms.filter((f) => f.id !== id)),
    onSettled: reread,
  });
  return { save, remove };
}

/** What a visitor answered in one conversation, or everything of one contact, newest first. */
export function useFormSubmissions(workspaceId: string | undefined, of: SubmissionsOf | null) {
  const list = useInfiniteQuery({
    queryKey: [...formSubmissionsKey(workspaceId), of],
    queryFn: ({ pageParam, signal }) => widgetFormsApi.submissions(workspaceId!, of!, pageParam || undefined, signal),
    initialPageParam: '',
    getNextPageParam: (last) => (last.length >= SUBMISSIONS_PAGE ? last[last.length - 1].created_at : undefined),
    enabled: !!workspaceId && !!of,
    retry,
  });
  const submissions = useMemo(() => {
    const seen = new Set<string>();
    return (list.data?.pages ?? []).flat().filter((s) => !seen.has(s.id) && seen.add(s.id));
  }, [list.data]);
  return { ...list, submissions };
}
