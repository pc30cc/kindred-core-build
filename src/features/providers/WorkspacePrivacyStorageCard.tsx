/**
 * Workspace-level Privacy Export Storage override card.
 *
 * Lets a workspace owner/admin pick a dedicated storage provider for THIS
 * workspace's privacy export artifacts, overriding the platform default.
 * Backend resolution order (in server/services/privacy/storageResolver.ts):
 *   1) workspace override (this card), once it has what its provider needs
 *      (shared/privacyStorage.ts)
 *   2) platform default (Admin → Providers → Privacy Export Storage)
 *   3) otherwise the export job fails with a clear error
 *
 * Sensitive: privacy export ZIPs contain raw subject PII. We make this UI
 * intentionally distinct from generic provider settings.
 */
import { useEffect, useState } from 'react';
import { useTranslation, type TranslationKey } from '@/i18n';
import { ShieldAlert, Save, Loader2, Trash2 } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import { toast } from '@/lib/toast';
import { settingsErrorMessage } from '@/lib/settingsErrors';
import {
  useWorkspacePrivacyStorage,
  useUpsertWorkspacePrivacyStorage,
  useClearWorkspacePrivacyStorage,
  type PrivacyStorageProvider,
} from '@/hooks/useWorkspacePrivacyStorage';
import { missingPrivacyStorageFields } from '../../../shared/privacyStorage';
import { useUnsavedChanges } from '@/features/unsaved/unsavedChanges';

interface FieldDef { key: string; label: TranslationKey; placeholder?: string; secret?: boolean; }

// No "local disk": a workspace cannot pick a directory on the server
// (server/services/privacy/storageResolver.ts). Endpoints must be public https.
const PROVIDER_FIELDS: Record<PrivacyStorageProvider, FieldDef[]> = {
  s3: [
    { key: 'bucket', label: 'settings.providersPage.storage.bucket' },
    { key: 'region', label: 'settings.providersPage.storage.region', placeholder: 'us-east-1' },
    { key: 'access_key_id', label: 'settings.providersPage.storage.accessKey' },
    { key: 'secret_access_key', label: 'settings.providersPage.storage.secretKey', secret: true },
    { key: 'endpoint', label: 'settings.providersPage.storage.endpointOptional', placeholder: 'https://s3.example.com' },
  ],
  cloudflare_r2: [
    { key: 'bucket', label: 'settings.providersPage.storage.bucket' },
    { key: 'access_key_id', label: 'settings.providersPage.storage.accessKey' },
    { key: 'secret_access_key', label: 'settings.providersPage.storage.secretKey', secret: true },
    { key: 'endpoint', label: 'settings.providersPage.storage.endpoint', placeholder: 'https://<account>.r2.cloudflarestorage.com' },
  ],
  minio: [
    { key: 'bucket', label: 'settings.providersPage.storage.bucket' },
    { key: 'access_key_id', label: 'settings.providersPage.storage.accessKey' },
    { key: 'secret_access_key', label: 'settings.providersPage.storage.secretKey', secret: true },
    { key: 'endpoint', label: 'settings.providersPage.storage.endpoint', placeholder: 'https://minio.example.com' },
    { key: 'region', label: 'settings.providersPage.storage.region', placeholder: 'us-east-1' },
  ],
  do_spaces: [
    { key: 'bucket', label: 'settings.providersPage.storage.spaceName' },
    { key: 'region', label: 'settings.providersPage.storage.region', placeholder: 'nyc3' },
    { key: 'access_key_id', label: 'settings.providersPage.storage.accessKey' },
    { key: 'secret_access_key', label: 'settings.providersPage.storage.secretKey', secret: true },
    { key: 'endpoint', label: 'settings.providersPage.storage.endpoint', placeholder: 'https://nyc3.digitaloceanspaces.com' },
  ],
  bunny_storage: [
    { key: 'storage_zone', label: 'settings.providersPage.storage.storageZone' },
    { key: 'api_key', label: 'settings.providersPage.storage.apiKey', secret: true },
    { key: 'region', label: 'settings.providersPage.storage.regionOptional', placeholder: 'de' },
  ],
};

export function WorkspacePrivacyStorageCard({ workspaceId }: { workspaceId: string }) {
  const { t, locale } = useTranslation();
  const { data: existing, isLoading, isError, isFetching, refetch } = useWorkspacePrivacyStorage(workspaceId);
  const upsert = useUpsertWorkspacePrivacyStorage(workspaceId);
  const clear = useClearWorkspacePrivacyStorage(workspaceId);

  const [provider, setProvider] = useState<PrivacyStorageProvider>('s3');
  const [config, setConfig] = useState<Record<string, string>>({});
  // A save was asked for: the empty fields it needs are named.
  const [asked, setAsked] = useState(false);

  // The form is the stored row of this workspace, or empty: never what was
  // typed for another one.
  useEffect(() => {
    setProvider(existing?.provider_name ?? 's3');
    setConfig((existing?.config || {}) as Record<string, string>);
    setAsked(false);
  }, [existing, workspaceId]);
  const stored = (existing?.config || {}) as Record<string, string>;
  useUnsavedChanges(!clear.isPending && (existing?.provider_name === provider
    ? Object.keys({ ...stored, ...config }).some((key) => (config[key] ?? '') !== (stored[key] ?? ''))
    : Object.values(config).some(Boolean)));

  const fields = PROVIDER_FIELDS[provider] || [];
  const isSaved = (key: string) =>
    existing?.provider_name === provider && !!existing.secretSet?.[key] && !config[key];
  const missing: string[] = missingPrivacyStorageFields(provider, (key) => !!config[key]?.trim() || isSaved(key));
  const labelsOf = (keys: string[]) => (PROVIDER_FIELDS[existing?.provider_name ?? provider] ?? [])
    .filter((f) => keys.includes(f.key)).map((f) => t(f.label)).join(locale === 'fa' ? '، ' : ', ');

  // Why, in the panel's language, never the server's words.
  const reasonOf = (e: unknown) => ((e as { code?: string }).code === 'invalid_storage_config'
    ? t('settings.providersPage.storage.refused')
    : settingsErrorMessage(e, t));

  const onSave = () => {
    setAsked(true);
    if (missing.length) {
      document.getElementById(`privacy-storage-${missing[0]}`)?.focus();
      return;
    }
    upsert.mutate(
      { provider_name: provider, config },
      {
        onSuccess: () => toast.success(t('settings.providersPage.storage.saved')),
        onError: (e) => toast.error(t('settings.providersPage.saveFailed'), { description: reasonOf(e) }),
      },
    );
  };

  const onClear = () => {
    clear.mutate(undefined, {
      onSuccess: () => {
        toast.success(t('settings.providersPage.storage.removed'));
        setProvider('s3');
        setConfig({});
      },
      onError: (e) => toast.error(t('settings.providersPage.saveFailed'), { description: reasonOf(e) }),
    });
  };

  return (
    <Card className="border-warning/30">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <ShieldAlert className="w-4 h-4 text-warning" />
          {t('settings.providersPage.storage.title')}
        </CardTitle>
        <CardDescription className="text-xs">
          {t('settings.providersPage.storage.description')}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <Alert>
          <AlertTitle className="text-xs">{t('settings.providersPage.storage.orderTitle')}</AlertTitle>
          <AlertDescription className="text-xs space-y-0.5 mt-1">
            <ol className="list-decimal ps-4 space-y-0.5">
              <li>{t('settings.providersPage.storage.order1')}</li>
              <li>{t('settings.providersPage.storage.order2')}</li>
              <li>{t('settings.providersPage.storage.order3')}</li>
            </ol>
          </AlertDescription>
        </Alert>

        {isLoading ? (
          <div className="text-sm text-muted-foreground flex items-center gap-2">
            <Loader2 className="w-4 h-4 animate-spin" /> {t('common.loading')}
          </div>
        ) : isError && existing === undefined ? (
          <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-destructive">
            {t('adminProviders.privacyExport.loadFailed')}
            <Button variant="outline" size="sm" disabled={isFetching} onClick={() => { void refetch(); }}>
              {t('common.retry')}
            </Button>
          </div>
        ) : (
          <>
            {!!existing?.missing?.length && (
              <Alert role="status">
                <AlertTitle className="text-xs">{t('settings.providersPage.storage.notComplete')}</AlertTitle>
                <AlertDescription className="text-xs">
                  {t('settings.providersPage.storage.notCompleteHint', { fields: labelsOf(existing.missing) })}
                </AlertDescription>
              </Alert>
            )}
            <div className="space-y-2">
              <Label className="text-xs" htmlFor="privacy-storage-provider">{t('settings.providersPage.storage.provider')}</Label>
              <Select
                value={provider}
                onValueChange={(v) => { setProvider(v as PrivacyStorageProvider); setConfig({}); setAsked(false); }}
              >
                <SelectTrigger id="privacy-storage-provider"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="s3">Amazon S3</SelectItem>
                  <SelectItem value="cloudflare_r2">Cloudflare R2</SelectItem>
                  <SelectItem value="minio">{t('settings.providersPage.storage.minio')}</SelectItem>
                  <SelectItem value="do_spaces">DigitalOcean Spaces</SelectItem>
                  <SelectItem value="bunny_storage">BunnyCDN Storage</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="grid sm:grid-cols-2 gap-3">
              {fields.map((f) => (
                <div key={f.key} className="space-y-1.5">
                  <Label className="text-xs" htmlFor={`privacy-storage-${f.key}`}>{t(f.label)}</Label>
                  <Input
                    id={`privacy-storage-${f.key}`}
                    dir="ltr"
                    type={f.secret ? 'password' : 'text'}
                    placeholder={isSaved(f.key) ? t('adminProviders.privacyExport.savedKey') : f.placeholder}
                    value={config[f.key] ?? ''}
                    onChange={(e) => setConfig({ ...config, [f.key]: e.target.value })}
                    aria-invalid={asked && missing.includes(f.key)}
                    className={asked && missing.includes(f.key) ? 'border-destructive' : undefined}
                  />
                  {asked && missing.includes(f.key) && (
                    <p role="alert" className="text-xs text-destructive">
                      {t('settings.providersPage.storage.fieldRequired', { field: t(f.label) })}
                    </p>
                  )}
                </div>
              ))}
            </div>

            <div className="flex items-center justify-between">
              <Button onClick={onSave} disabled={upsert.isPending} size="sm" className="gap-1.5">
                {upsert.isPending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                {t('settings.providersPage.storage.save')}
              </Button>

              {existing && (
                <AlertDialog>
                  <AlertDialogTrigger asChild>
                    <Button variant="ghost" size="sm" className="text-destructive hover:text-destructive">
                      <Trash2 className="h-3.5 w-3.5 me-1" /> {t('settings.providersPage.storage.remove')}
                    </Button>
                  </AlertDialogTrigger>
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle>{t('settings.providersPage.storage.removeTitle')}</AlertDialogTitle>
                      <AlertDialogDescription>
                        {t('settings.providersPage.storage.removeDescription')}
                      </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                      <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
                      <AlertDialogAction onClick={onClear}>{t('settings.providersPage.storage.removeConfirm')}</AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
              )}
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
