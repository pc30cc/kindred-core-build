/** What the assistant may read in a connected store; a switch is saved when it is pressed. */
import { useMutation } from '@tanstack/react-query';
import { ShieldCheck } from 'lucide-react';
import { SectionHeading } from '@/features/calls/callCenterUi';
import { useTranslation, type TranslationKey } from '@/i18n';
import { useGuideParams } from '../guides/params';
import { usePluginErrors } from '../pluginErrors';
import { usePluginNames } from '../pluginNames';
import { storesApi, type StoreConnection, type StoreFeatures, type StoreProvider } from './api';
import { PermissionList } from './PermissionList';
import { permissionsOf, STORE_PERMISSIONS, type Permissions } from './permissions';

export function StorePermissions({ workspaceId, provider, store, features, disabled, refresh }: {
  workspaceId: string;
  provider: StoreProvider;
  store: StoreConnection;
  features: StoreFeatures;
  disabled: boolean;
  refresh: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const { nameOf } = usePluginNames();
  const { toastError } = usePluginErrors(nameOf(provider));
  const params = useGuideParams(provider);
  const save = useMutation({
    // One after the other, in the order they were pressed.
    scope: { id: `store-permissions:${store.id}` },
    // Without a connection it fails at once, and the switch goes back.
    networkMode: 'always',
    // Only what was pressed: the server keeps the others as they are stored.
    mutationFn: ({ pressed }: { shown: Permissions; pressed: Permissions }) => storesApi.setPermissions(workspaceId, store.id, pressed),
    onError: toastError,
    onSettled: refresh,
  });
  // A switch moves when it is pressed, and goes back if it could not be saved.
  const permissions = save.isPending ? save.variables.shown : permissionsOf(STORE_PERMISSIONS[provider], store.permissions);

  return (
    <section className="space-y-4 border-t border-border/70 pt-5">
      <div className="space-y-2">
        <SectionHeading icon={ShieldCheck} wrap title={t('plugins.stores.permissions.title')} />
        <p className="text-sm leading-relaxed text-muted-foreground">{t(`plugins.${provider}.permissions.description` as TranslationKey, { ...params })}</p>
      </div>
      <PermissionList provider={provider} permissions={permissions} features={features} disabled={disabled} onChange={(shown, pressed) => save.mutate({ shown, pressed })} />
    </section>
  );
}
