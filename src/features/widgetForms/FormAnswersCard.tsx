/**
 * What a visitor answered in the workspace's forms, for the operator: in a
 * conversation (the pre-chat answers too) or of a contact. Not shown while
 * there is nothing to show; the answers stay readable without the plan.
 */
import { useEffect, useRef } from 'react';
import { ClipboardList, Download, Loader2 } from 'lucide-react';
import { useTranslation } from '@/i18n';
import { formatDateTime } from '@/lib/date';
import { cn } from '@/lib/utils';
import { openAuthedAttachment } from '@/lib/mediaObjectUrl';
import { toast } from '@/hooks/use-toast';
import { useFormSubmissions } from '@/hooks/useWidgetForms';
import { AiAgentApiError } from '@/lib/ai-agent/client';
import { attachmentUrl } from '@/components/inbox/MessageAttachmentView';
import { LoadFailed } from '@/components/inbox/LoadFailed';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import type { FormSubmission, SubmissionsOf } from '@/lib/widget-forms-api';
import { formAnswerText } from '../../../shared/widgetForms';
import { answerWords, formWord, type Translate } from './words';

type Props = SubmissionsOf & {
  workspaceId: string | undefined;
  /** Read again when this changes: the thread got another form's answers. */
  refreshToken?: string;
  className?: string;
};

export function FormAnswersCard(props: Props) {
  const { workspaceId, refreshToken, className } = props;
  const { t, locale } = useTranslation();
  const of: SubmissionsOf = 'conversationId' in props ? { conversationId: props.conversationId } : { contactId: props.contactId };
  const read = useFormSubmissions(workspaceId, of);
  const { refetch, submissions } = read;
  const token = useRef(refreshToken);
  useEffect(() => {
    if (token.current === refreshToken) return;
    token.current = refreshToken;
    void refetch();
  }, [refreshToken, refetch]);

  // Not this member's to read, or not there before migration 462: nothing to say.
  const refused = read.error instanceof AiAgentApiError && [403, 404, 409].includes(read.error.status);
  if (!submissions.length && (!read.isError || refused)) return null;

  return (
    <section data-form-answers aria-label={formWord(t, 'answers.title')} className={cn('space-y-2 rounded-xl border border-border/40 bg-secondary/20 p-3 text-start', className)}>
      <h3 className="flex items-center gap-1.5 text-xs font-semibold text-foreground"><ClipboardList className="h-3.5 w-3.5 text-primary" aria-hidden />{formWord(t, 'answers.title')}</h3>
      {!submissions.length
        ? <LoadFailed compact title={formWord(t, 'answers.loadFailed')} onRetry={refetch} />
        : (
          <ul className="space-y-3">
            {submissions.map((one) => <li key={one.id} data-submission={one.id} className="border-t border-border/40 pt-2 first:border-0 first:pt-0"><Submission t={t} locale={locale} submission={one} /></li>)}
          </ul>
        )}
      {read.hasNextPage && (
        <Button type="button" variant="ghost" size="sm" className="h-11 w-full text-xs sm:h-8" disabled={read.isFetchingNextPage} onClick={() => void read.fetchNextPage()}>
          {read.isFetchingNextPage && <Loader2 className="me-1.5 h-3.5 w-3.5 animate-spin" aria-hidden />}{formWord(t, 'answers.older')}
        </Button>
      )}
    </section>
  );
}

function Submission({ t, locale, submission }: { t: Translate; locale: string; submission: FormSubmission }) {
  const words = answerWords(t);
  const when = (at: string) => formatDateTime(at, { dateStyle: 'medium', timeStyle: 'short' }, locale);
  const { attachment } = submission;
  // The form's own name where only its team gave it one.
  const name = submission.placement === 'chat' ? submission.form_name : formWord(t, `${submission.placement}.name`);
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
        <p dir="auto" className="min-w-0 truncate text-xs font-medium text-foreground">{name}</p>
        {submission.revision > 1 && <Badge variant="secondary" className="text-[10px]" title={formWord(t, 'answers.changedAt', { time: when(submission.updated_at) })}>{formWord(t, 'answers.changed')}</Badge>}
        <time dateTime={submission.created_at} className="ms-auto text-[11px] text-muted-foreground">{when(submission.created_at)}</time>
      </div>
      {submission.answers.length ? (
        <dl className="space-y-1.5">
          {submission.answers.map((answer) => (
            <div key={answer.field}>
              <dt dir="auto" className="text-[11px] text-muted-foreground">{answer.label}</dt>
              <dd className="whitespace-pre-wrap break-words text-xs text-foreground">
                {answer.type === 'attachment'
                  ? <AnswerFile t={t} attachment={attachment ?? null} />
                  : answer.type === 'email' || answer.type === 'phone'
                    ? <bdi dir="ltr" data-latin-digits="">{formAnswerText(answer, words, locale)}</bdi>
                    : <span dir="auto">{formAnswerText(answer, words, locale)}</span>}
              </dd>
            </div>
          ))}
        </dl>
      ) : <p className="text-[11px] text-muted-foreground">{formWord(t, 'answers.empty')}</p>}
    </div>
  );
}

function AnswerFile({ t, attachment }: { t: Translate; attachment: NonNullable<FormSubmission['attachment']> | null }) {
  if (attachment?.status !== 'attached') {
    return <span className="text-muted-foreground">{formWord(t, attachment && ['pending', 'uploaded'].includes(attachment.status) ? 'answers.fileWaiting' : 'answers.fileGone')}</span>;
  }
  const open = async () => {
    if (!(await openAuthedAttachment(attachmentUrl(attachment.id, 'attachment'), attachment.file_name))) {
      toast({ title: formWord(t, 'answers.downloadFailed'), variant: 'destructive' });
    }
  };
  return (
    <button type="button" onClick={() => void open()} aria-label={formWord(t, 'answers.download', { name: attachment.file_name })} className="inline-flex min-h-11 max-w-full items-center gap-1.5 text-primary hover:underline sm:min-h-0">
      <Download className="h-3.5 w-3.5 shrink-0" aria-hidden /><bdi className="truncate">{attachment.file_name}</bdi>
    </button>
  );
}
