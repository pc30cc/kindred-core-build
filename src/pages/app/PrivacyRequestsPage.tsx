/**
 * Workspace admin: the workspace's visitor privacy settings (VisitorPrivacyCard)
 * and the list of all privacy jobs in the active workspace.
 * Polled every 5s while any non-terminal job is present.
 */
import { useTranslation } from '@/i18n';
import { useActiveWorkspace } from '@/hooks/useWorkspace';
import { useWorkspaceRole, isWorkspaceAdmin } from '@/hooks/useWorkspaceRole';
import { usePrivacyJobs } from '@/hooks/usePrivacyJobs';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { PrivacyJobsTable } from '@/components/privacy/PrivacyJobsTable';
import { VisitorPrivacyCard } from '@/components/privacy/VisitorPrivacyCard';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { ReadPending } from '@/components/common/ReadPending';
import { SkeletonCard } from '@/components/common/Skeletons';
import { ShieldAlert } from 'lucide-react';

export default function PrivacyRequestsPage() {
  const { t, dir } = useTranslation();
  const { workspace } = useActiveWorkspace();
  const roleRead = useWorkspaceRole(workspace?.id);
  const role = roleRead.data;
  const admin = isWorkspaceAdmin(role);
  const { data, isLoading, isError } = usePrivacyJobs(workspace?.id, !!workspace && admin);

  // Refused once the role is known; one not read yet is no refusal.
  if (role === undefined) return <ReadPending query={roleRead} skeleton={<div className="p-6 max-w-6xl mx-auto"><SkeletonCard lines={4} /></div>} />;

  if (!admin) {
    return (
      <div className="p-6 max-w-3xl mx-auto" dir={dir}>
        <Alert variant="destructive">
          <ShieldAlert className="h-4 w-4" />
          <AlertTitle>{t('privacy.requests.forbiddenTitle')}</AlertTitle>
          <AlertDescription>{t('privacy.requests.forbiddenDescription')}</AlertDescription>
        </Alert>
      </div>
    );
  }

  return (
    <div className="p-6 max-w-6xl mx-auto space-y-6" dir={dir}>
      <div>
        <h1 className="text-2xl font-bold">{t('privacy.requests.title')}</h1>
        <p className="text-sm text-muted-foreground mt-1">{t('privacy.requests.subtitle')}</p>
      </div>

      <VisitorPrivacyCard key={workspace?.id} workspaceId={workspace?.id} />

      <Card>
        <CardHeader>
          <CardTitle>{t('privacy.requests.listTitle')}</CardTitle>
          <CardDescription>{t('privacy.requests.listDescription')}</CardDescription>
        </CardHeader>
        <CardContent className="p-0">
          <PrivacyJobsTable jobs={data?.jobs ?? []} isLoading={isLoading} isError={isError} showActor />
        </CardContent>
      </Card>
    </div>
  );
}
