/**
 * App Review: the demo account and contact details Apple's reviewer needs,
 * plus the account-deletion requirement (5.1.1(v)) that an app with sign-in
 * cannot ship without.
 *
 * The demo PASSWORD is deliberately not a field here. Apple reads it from App
 * Store Connect, and a reviewer credential sitting in the product database is
 * a standing liability for no benefit.
 */
import { useState } from 'react';
import { UserCheck, Trash2, Lock, Apple, AtSign, Building2, Clock, CircleDashed } from 'lucide-react';
import { useTranslation } from '@/i18n';
import { useEdition } from '@/hooks/useEdition';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { LoadFailed } from '@/components/admin/LoadFailed';
import {
  SettingsSection, FieldGrid, TextField, TextAreaField, SwitchField,
} from '@/components/admin/settings/SettingsFields';
import {
  useAppReviewAccount, useSeedAppReviewAccount, useSetAppReviewEnabled,
  type MobileAppSettings,
} from '@/hooks/useMobileApp';
import { appReviewAccountFallback } from './nativeBuild';
import { mobileProblems, useProblemWords } from '@/components/admin/settings/appProblems';

/**
 * The account Apple signs in with (migration 248): whether it may sign in,
 * and a button that makes — or, before each submission, remakes — it and
 * its English demo workspace. The password is sent once, to be hashed; it
 * is never shown again.
 */
function AppReviewAccountSection() {
  const { t, locale } = useTranslation();
  const account = useAppReviewAccount();
  const seed = useSeedAppReviewAccount();
  const toggle = useSetAppReviewEnabled();
  const [password, setPassword] = useState('');
  const [message, setMessage] = useState<string | null>(null);

  const { edition } = useEdition();
  const status = account.data;
  const exists = status?.exists === true;

  const describe = (error: unknown) => {
    const code = (error as Error).message;
    if (code === 'password_required') return t('admin.mobileApp.reviewAccount.passwordRequired');
    if (code === 'password_too_short') return t('admin.mobileApp.reviewAccount.passwordTooShort');
    return t('admin.mobileApp.reviewAccount.failed', { error: code });
  };

  const runSeed = () => {
    setMessage(null);
    seed.mutate(password ? { password } : {}, {
      onSuccess: () => {
        setPassword('');
        setMessage(t('admin.mobileApp.reviewAccount.done'));
      },
      onError: (error) => setMessage(describe(error)),
    });
  };

  // Whether the account exists is only said from an answer.
  if (!status) {
    return (
      <SettingsSection
        icon={Apple}
        heading={t('admin.mobileApp.reviewAccount.heading')}
        caption={t('admin.mobileApp.reviewAccount.caption')}
      >
        {account.isError ? (
          <LoadFailed message={t('admin.mobileApp.common.loadFailed')} onRetry={() => { void account.refetch(); }} />
        ) : (
          <Skeleton className="h-24 w-full" />
        )}
      </SettingsSection>
    );
  }

  const seededAt = status.seeded_at
    ? t('admin.mobileApp.reviewAccount.seededAt', {
        when: new Date(status.seeded_at).toLocaleString(locale),
      })
    : t('admin.mobileApp.reviewAccount.neverSeeded');

  return (
    <SettingsSection
      icon={Apple}
      heading={t('admin.mobileApp.reviewAccount.heading')}
      caption={t('admin.mobileApp.reviewAccount.caption')}
    >
      {exists ? (
        <SwitchField
          label={t('admin.mobileApp.reviewAccount.enabled')}
          hint={t('admin.mobileApp.reviewAccount.enabledHint')}
          checked={status.enabled === true}
          disabled={toggle.isPending}
          onChange={(enabled) => {
            setMessage(null);
            toggle.mutate(enabled, { onError: (error) => setMessage(describe(error)) });
          }}
        />
      ) : (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <CircleDashed className="h-4 w-4 shrink-0 text-warning" />
          {t('admin.mobileApp.reviewAccount.missing')}
        </p>
      )}

      {/* Who signs in and when the sample data was made: never a password. */}
      <div className="space-y-1.5 rounded-xl border bg-muted/30 px-3.5 py-3 text-xs text-muted-foreground">
        <p className="flex min-w-0 items-center gap-2">
          <AtSign className="h-3.5 w-3.5 shrink-0" />
          <bdi dir="ltr" className="min-w-0 font-mono text-foreground [overflow-wrap:anywhere]">{status?.email ?? appReviewAccountFallback(edition)}</bdi>
        </p>
        {status.workspace_name && (
          <p className="flex min-w-0 items-center gap-2">
            <Building2 className="h-3.5 w-3.5 shrink-0" />
            <span className="min-w-0">{t('admin.mobileApp.reviewAccount.workspace')}: <span className="text-foreground">{status.workspace_name}</span></span>
          </p>
        )}
        <p className="flex min-w-0 items-center gap-2">
          <Clock className="h-3.5 w-3.5 shrink-0" />
          <span className="min-w-0">{seededAt}</span>
        </p>
      </div>

      <TextField
        label={t('admin.mobileApp.reviewAccount.password')}
        hint={t('admin.mobileApp.reviewAccount.passwordHint')}
        type="password"
        value={password}
        dir="ltr"
        onChange={setPassword}
      />

      <div className="space-y-1">
        <Button onClick={runSeed} disabled={seed.isPending}>
          {exists ? t('admin.mobileApp.reviewAccount.refresh') : t('admin.mobileApp.reviewAccount.seed')}
        </Button>
        <p className="text-xs text-muted-foreground">{t('admin.mobileApp.reviewAccount.refreshHint')}</p>
      </div>

      {message && <p className="rounded-xl border bg-muted/30 px-3 py-2 text-sm" role="status">{message}</p>}
    </SettingsSection>
  );
}

export function MobileReviewTab({
  draft,
  set,
}: {
  draft: MobileAppSettings;
  set: (patch: Partial<MobileAppSettings>) => void;
}) {
  const { t } = useTranslation();
  const words = useProblemWords(mobileProblems(draft));

  return (
    <div className="space-y-4">
      <AppReviewAccountSection />

      <SettingsSection
        icon={UserCheck}
        heading={t('admin.mobileApp.review.contact')}
        caption={t('admin.mobileApp.review.contactHint')}
      >
        <FieldGrid>
          <TextField
            label={t('admin.mobileApp.review.contactName')}
            value={draft.review_contact_name ?? ''}
            onChange={(value) => set({ review_contact_name: value || null })}
          />
          <TextField
            label={t('admin.mobileApp.review.contactEmail')}
            hint={t('admin.mobileApp.review.contactEmailHint')}
            value={draft.review_contact_email ?? ''}
            dir="ltr"
            onChange={(value) => set({ review_contact_email: value || null })}
          />
          <TextField
            label={t('admin.mobileApp.review.contactPhone')}
            hint={t('admin.mobileApp.review.contactPhoneHint')}
            value={draft.review_contact_phone ?? ''}
            dir="ltr"
            onChange={(value) => set({ review_contact_phone: value || null })}
          />
        </FieldGrid>
        <TextAreaField
          label={t('admin.mobileApp.review.notes')}
          hint={t('admin.mobileApp.review.notesHint')}
          value={draft.review_notes ?? ''}
          rows={6}
          onChange={(value) => set({ review_notes: value || null })}
        />
      </SettingsSection>

      <SettingsSection
        icon={Lock}
        heading={t('admin.mobileApp.review.demoAccount')}
        caption={t('admin.mobileApp.review.demoAccountHint')}
      >
        <SwitchField
          label={t('admin.mobileApp.review.demoRequired')}
          hint={t('admin.mobileApp.review.demoRequiredHint')}
          checked={draft.demo_account_required}
          onChange={(demo_account_required) => set({ demo_account_required })}
        />
        {draft.demo_account_required && (
          <>
            <TextField
              label={t('admin.mobileApp.review.demoUsername')}
              hint={t('admin.mobileApp.review.demoUsernameHint')}
              value={draft.demo_account_username ?? ''}
              dir="ltr"
              onChange={(value) => set({ demo_account_username: value || null })}
            />
            <p className="rounded-xl bg-amber-500/10 p-3 text-xs text-amber-700 dark:text-amber-400">
              {t('admin.mobileApp.review.demoPasswordNotice')}
            </p>
            <TextAreaField
              label={t('admin.mobileApp.review.demoNotes')}
              hint={t('admin.mobileApp.review.demoNotesHint')}
              value={draft.demo_account_notes ?? ''}
              rows={4}
              onChange={(value) => set({ demo_account_notes: value || null })}
            />
          </>
        )}
      </SettingsSection>

      <SettingsSection
        icon={Trash2}
        heading={t('admin.mobileApp.review.accountDeletion')}
        caption={t('admin.mobileApp.review.accountDeletionHint')}
      >
        <SwitchField
          label={t('admin.mobileApp.review.accountDeletionSupported')}
          hint={t('admin.mobileApp.review.accountDeletionSupportedHint')}
          checked={draft.account_deletion_supported}
          onChange={(account_deletion_supported) => set({ account_deletion_supported })}
        />
        <TextField
          label={t('admin.mobileApp.review.accountDeletionUrl')}
          hint={t('admin.mobileApp.review.accountDeletionUrlHint')}
          value={draft.account_deletion_url ?? ''}
          dir="ltr"
          onChange={(value) => set({ account_deletion_url: value || null })}
          invalid={words('account_deletion_url')}
        />
      </SettingsSection>
    </div>
  );
}
