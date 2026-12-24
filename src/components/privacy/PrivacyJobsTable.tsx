/**
 * Shared table of privacy jobs. Used by both Settings → Privacy (self) and
 * the workspace admin Privacy Requests page.
 */
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from '@/components/ui/table';
import { Button } from '@/components/ui/button';
import { Loader2, Download, X, AlertCircle } from 'lucide-react';
import { PrivacyJobStatusBadge } from './PrivacyJobStatusBadge';
import { useCancelPrivacyJob, downloadExport } from '@/hooks/usePrivacyJobs';
import { toast } from '@/hooks/use-toast';
import type { PrivacyJob } from '@/lib/privacy-api';
import { useTranslation, type TranslationKey } from '@/i18n';
import { settingsErrorMessage } from '@/lib/settingsErrors';
import { generalErrorText } from '@/lib/errorText';

function maskEmail(email?: string | null): string {
  if (!email) return '—';
  const [u, d] = email.split('@');
  if (!d) return email;
  const head = u.length <= 2 ? u[0] : u.slice(0, 2);
  return `${head}***@${d}`;
}

function fmt(dt?: string | null): string {
  return dt ? new Date(dt).toLocaleString() : '—';
}

export interface PrivacyJobsTableProps {
  jobs: PrivacyJob[];
  isLoading?: boolean;
  /** The list could not be read: said instead of "no requests". */
  isError?: boolean;
  showActor?: boolean;
}

export function PrivacyJobsTable({ jobs, isLoading, isError, showActor = false }: PrivacyJobsTableProps) {
  const { t } = useTranslation();
  const cancel = useCancelPrivacyJob();

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-10">
        <Loader2 className="w-5 h-5 animate-spin text-muted-foreground" />
      </div>
    );
  }
  if (isError && !jobs.length) {
    return (
      <div role="alert" className="text-center py-10 text-sm text-destructive">
        {t('privacy.requests.loadFailed')}
      </div>
    );
  }
  if (!jobs.length) {
    return (
      <div className="text-center py-10 text-sm text-muted-foreground">
        {t('privacy.requests.empty')}
      </div>
    );
  }

  /** A job's stored reason is the worker's own note: the one a person can act on is said, the rest is one sentence. */
  const jobErrorText = (stored: string) => (stored.includes('belongs to more than one contact')
    ? t('privacy.requests.severalContacts')
    : generalErrorText(null));

  const handleDownload = async (id: string) => {
    try { await downloadExport(id); }
    catch (e) {
      toast({ title: t('privacy.download.failed'), description: settingsErrorMessage(e, t), variant: 'destructive' });
    }
  };

  const handleCancel = (id: string) => cancel.mutate(id, {
    onError: (e) => toast({
      title: t('privacy.requests.cancelFailed'),
      description: (e as { status?: number }).status === 409
        ? t('privacy.requests.cancelTooLate')
        : settingsErrorMessage(e, t),
      variant: 'destructive',
    }),
  });

  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>{t('privacy.table.action')}</TableHead>
          <TableHead>{t('privacy.table.subject')}</TableHead>
          {showActor && <TableHead>{t('privacy.table.actor')}</TableHead>}
          <TableHead>{t('privacy.table.requestedAt')}</TableHead>
          <TableHead>{t('privacy.table.completedAt')}</TableHead>
          <TableHead>{t('common.status')}</TableHead>
          <TableHead className="text-end">{t('privacy.table.take')}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {jobs.map((j) => {
          const email = j.resolved_identity?.emails?.[0];
          return (
            <TableRow key={j.id}>
              <TableCell className="font-medium capitalize">
                {t(`privacy.action.${j.action}` as TranslationKey)}
                {' '}
                <span className="text-xs text-muted-foreground">({t(`privacy.subjectType.${j.subject_type}` as TranslationKey)})</span>
              </TableCell>
              <TableCell className="text-sm">
                {/* An erased person has no name or address left: the start of the code their requests share. */}
                {email ? <bdi dir="ltr">{maskEmail(email)}</bdi>
                  : j.subject_email_hash ? <bdi dir="ltr" data-latin-digits="" className="font-mono text-xs text-muted-foreground">{j.subject_email_hash.slice(0, 8)}…</bdi>
                    : '—'}
              </TableCell>
              {showActor && (
                <TableCell className="text-xs text-muted-foreground"><bdi>{j.actor_name || '—'}</bdi></TableCell>
              )}
              <TableCell className="text-xs text-muted-foreground">{fmt(j.requested_at)}</TableCell>
              <TableCell className="text-xs text-muted-foreground">{fmt(j.completed_at)}</TableCell>
              <TableCell>
                <PrivacyJobStatusBadge status={j.status} />
                {j.status === 'failed' && j.error_message && (
                  <div className="flex items-center gap-1 text-xs text-destructive mt-1">
                    <AlertCircle className="w-3 h-3" />
                    <span className="max-w-[260px]">{jobErrorText(j.error_message)}</span>
                  </div>
                )}
              </TableCell>
              <TableCell className="text-end">
                {j.action === 'export' && j.status === 'completed' && j.artifact_path && (
                  <Button size="sm" variant="outline" onClick={() => handleDownload(j.id)} className="gap-1.5">
                    <Download className="w-3.5 h-3.5" />
                    {t('privacy.download.button')}
                  </Button>
                )}
                {j.status === 'pending' && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => handleCancel(j.id)}
                    disabled={cancel.isPending}
                    className="gap-1.5"
                  >
                    <X className="w-3.5 h-3.5" />
                    {t('common.cancel')}
                  </Button>
                )}
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}
