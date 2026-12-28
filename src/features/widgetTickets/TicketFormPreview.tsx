/**
 * The ticket form as a visitor nobody knows yet gets it: the rule that makes
 * it (shared/visitorTickets.ts), drawn by the forms' own module in the
 * widget's look, and the text they read once it was sent.
 */
import { useMemo } from 'react';
import { CircleCheck } from 'lucide-react';
import { useTranslation } from '@/i18n';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { ModulePreview } from '@/features/widgetForms/ModulePreview';
import { usePreviewLook, usePreviewWords } from '@/features/widgetForms/usePreviewLook';
import { formWord } from '@/features/widgetForms/words';
import { visitorLanguage } from '../../../shared/visitorLanguages';
import { ticketForm, type TicketFormSetting } from '../../../shared/visitorTickets';
import type { FormOption } from '../../../shared/widgetForms';
import type { TicketWordKey } from '../../../shared/widgetTicketWords';
import { NOBODY } from './usePreviewTickets';
import { ticketWords } from './words';

export function TicketFormPreview({ workspaceId, form, words, departments, attachments, language }: {
  workspaceId: string;
  form: TicketFormSetting;
  /** The visitors' words; undefined while they are on their way. */
  words: Record<TicketWordKey, string> | undefined;
  departments: readonly FormOption[];
  attachments: boolean;
  language: string;
}) {
  const { t, locale } = useTranslation();
  const w = ticketWords(t, locale);
  const look = usePreviewLook(workspaceId, language);
  const formWords = usePreviewWords(language);
  const draw = useMemo(() => words && formWords && {
    form: ticketForm(form, { words, attachments, departments, known: NOBODY }),
    words: formWords, actions: { submit: words.send }, file: { maxMb: 10, accept: '' },
  }, [form, words, formWords, attachments, departments]);
  const done = form.done || words?.done;

  return (
    <Card className="card-elevated" data-tickets-preview>
      <CardHeader className="pb-3">
        <CardTitle className="text-base">{formWord(t, 'preview.title')}</CardTitle>
        <CardDescription>{formWord(t, 'preview.hint')}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <ModulePreview look={look} draw={draw || undefined} />
        {done && (
          <div className="space-y-1">
            <p className="text-xs text-muted-foreground">{w('after')}</p>
            <p data-tickets-done lang={visitorLanguage(language)?.intl ?? language} dir="auto" className="flex items-start gap-2 rounded-lg border border-border bg-secondary/30 p-3 text-xs leading-relaxed">
              <CircleCheck className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden /><span className="min-w-0 whitespace-pre-line [overflow-wrap:anywhere]">{done}</span>
            </p>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
