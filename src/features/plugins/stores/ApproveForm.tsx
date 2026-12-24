/**
 * The question on the approve page: which workspace a site is connected to,
 * what that changes there, and what the assistant may read.
 */
import { useEffect, useId, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { TLatin } from '@/features/aiModels/shared';
import { useTranslation } from '@/i18n';
import { PluginApiError } from '@/lib/plugins-api';
import { RefusalNotice } from '../messaging/RefusalNotice';
import { usePluginErrors, type PluginErrorWords } from '../pluginErrors';
import { usePluginNames } from '../pluginNames';
import { Notice } from '../ui';
import { pairingApi, storesApi, type PairingRequest } from './api';
import { leaveTo } from './leave';
import { PermissionList } from './PermissionList';
import { startingPermissions } from './permissions';
import { shortAddress } from './storeState';

export function ApproveForm({ state, request, workspaces, back, onOver }: {
  state: string;
  request: PairingRequest;
  /** Where this person may connect a site; at least one. */
  workspaces: readonly { id: string; name: string; slug: string }[];
  /** The shop's page to go back to without approving. */
  back: string | null;
  /** The request ended while the page was open: too late, used, or gone. */
  onOver: (code: string) => void;
}) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const id = useId();
  const provider = request.providerType;
  const { nameOf } = usePluginNames();
  const plugin = nameOf(provider);
  const { words } = usePluginErrors(plugin);
  const [workspaceId, setWorkspaceId] = useState(workspaces.length === 1 ? workspaces[0].id : '');
  const [permissions, setPermissions] = useState(() => startingPermissions(provider));
  const workspace = workspaces.find((one) => one.id === workspaceId);

  // Asked for each workspace that is chosen, and again whenever the page is come back to: its plan may be another by
  // then. A failure is told and not tried again unseen: these addresses are rate limited.
  const asked = { enabled: !!workspaceId, retry: false, networkMode: 'always' } as const;
  const target = useQuery({
    queryKey: ['commerce-pairing', state, workspaceId],
    queryFn: () => pairingApi.target(state, workspaceId),
    ...asked,
  });
  const plan = useQuery({
    queryKey: ['commerce-connections', workspaceId],
    queryFn: () => storesApi.list(workspaceId),
    ...asked,
  });
  // WHMCS starts from the server's own choice, and a store that comes back from the owner's earlier one.
  const keeps = target.data?.reconnects === true;
  const asksPermissions = provider !== 'whmcs' && !keeps;

  // Approving can end another shop's connection: it waits until it is known what it does here. Only a server from
  // before this question, whose 404 is not in our words, is approved on without the answer.
  const reading = target.isFetching;
  const refusal = target.error instanceof PluginApiError ? target.error : null;
  const gone = refusal?.code === 'not_found';
  const cannotSay = refusal?.status === 404 && !gone;
  const known = !reading && (target.isSuccess || cannotSay);
  const unread = !reading && target.isError && !gone && !cannotSay;
  useEffect(() => {
    if (gone) onOver('not_found');
  }, [gone, onOver]);

  const approve = useMutation({
    networkMode: 'always',
    mutationFn: () => pairingApi.approve(state, workspaceId, asksPermissions ? permissions : {}),
    onSuccess: ({ redirectUrl }) => leaveTo(redirectUrl),
    onError: (error) => {
      const code = 'code' in error ? String(error.code) : '';
      if (['expired', 'already_used', 'not_found'].includes(code)) onOver(code);
    },
  });
  const leaving = approve.isPending || approve.isSuccess;
  const blocked = target.data?.blocked ?? null;

  // Back from the shop, the browser may show this page as it was left, on its way out: it asks again what became of
  // the request.
  const { reset } = approve;
  useEffect(() => {
    const onShow = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      reset();
      void client.invalidateQueries({ queryKey: ['commerce-pairing', state] });
    };
    window.addEventListener('pageshow', onShow);
    return () => window.removeEventListener('pageshow', onShow);
  }, [client, reset, state]);

  return (
    <form
      className="space-y-6"
      onSubmit={(event) => {
        event.preventDefault();
        approve.mutate();
      }}
    >
      <div className="space-y-1.5">
        <Label htmlFor={id}>{t('commerceAuthorize.workspace')}</Label>
        <Select
          value={workspaceId}
          disabled={leaving}
          onValueChange={(next) => {
            approve.reset();
            setWorkspaceId(next);
          }}
        >
          {/* The whole name, on as many lines as it takes: the choice is about it. */}
          <SelectTrigger id={id} aria-describedby={`${id}-hint`} className="h-auto min-h-10 gap-2 text-start [&>span]:line-clamp-none [&>svg]:shrink-0">
            <SelectValue placeholder={t('commerceAuthorize.workspacePlaceholder')} />
          </SelectTrigger>
          <SelectContent className="max-w-[calc(100vw-2rem)]">
            {workspaces.map(({ id: value, name, slug }) => (
              <SelectItem key={value} value={value}>
                {name}
                {workspaces.some((other) => other.id !== value && other.name === name) && (
                  <> <span dir="ltr" data-latin-digits className="ms-1 text-muted-foreground">{slug}</span></>
                )}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p id={`${id}-hint`} className="text-xs leading-relaxed text-muted-foreground">{t('commerceAuthorize.workspaceHint')}</p>
      </div>

      {!blocked && target.data?.replaces && (
        <Replaces store={target.data.replaces.name || shortAddress(target.data.replaces.url)} plugin={plugin} />
      )}

      {!blocked && (
        <section className="space-y-3 border-t border-border/70 pt-5" aria-labelledby={`${id}-reads`}>
          <h2 id={`${id}-reads`} className="text-sm font-semibold text-foreground">{t('plugins.stores.permissions.title')}</h2>
          {keeps ? (
            <Notice tone="neutral" title={t('commerceAuthorize.reconnects.title')}><p>{t('commerceAuthorize.reconnects.body')}</p></Notice>
          ) : asksPermissions ? (
            <PermissionList
              provider={provider}
              permissions={permissions}
              features={plan.data?.features ?? { orders: true, customer_history: true }}
              disabled={leaving}
              onChange={setPermissions}
              className="sm:grid-cols-1"
            />
          ) : (
            <p className="text-sm leading-relaxed text-muted-foreground">{t('commerceAuthorize.whmcsPermissions')}</p>
          )}
          <p className="text-xs leading-relaxed text-muted-foreground">
            {t('commerceAuthorize.readOnly')}
            {asksPermissions && ` ${t('commerceAuthorize.permissionsHint', { plugin })}`}
          </p>
        </section>
      )}

      {blocked && (
        <Notice
          tone="warning"
          title={words(blocked).title}
          action={blocked === 'plan_locked' && workspace && (
            <Button asChild variant="outline" size="sm"><Link to={`/${workspace.slug}/billing`}>{t('commerceAuthorize.plans')}</Link></Button>
          )}
        >
          <p>{words(blocked).body}</p>
          {blocked === 'plan_locked' && <p>{t('commerceAuthorize.expiredHint')}</p>}
        </Notice>
      )}
      {unread && <CheckFailed refusal={words(target.error)} retry={() => void target.refetch()} />}
      {!blocked && approve.isError && <RefusalNotice refusal={words(approve.error)} />}

      <div className="flex flex-col gap-2 sm:flex-row-reverse">
        <Button type="submit" className="sm:flex-1" disabled={!known || !!blocked || leaving} aria-busy={reading || leaving}>
          {(reading || leaving) && <Loader2 className="animate-spin" aria-hidden />}
          {t(approve.isSuccess ? 'commerceAuthorize.approving' : 'commerceAuthorize.approve')}
        </Button>
        {back && (
          <Button type="button" variant="outline" className="sm:flex-1" disabled={leaving} onClick={() => leaveTo(back)}>
            {t('commerceAuthorize.cancel')}
          </Button>
        )}
      </div>
    </form>
  );
}

/** What approving would do in this workspace could not be read. */
function CheckFailed({ refusal, retry }: { refusal: PluginErrorWords; retry: () => void }) {
  const { t } = useTranslation();
  // The session has ended: asking again does not help, and this notice brings its own way to sign in.
  if (refusal.signIn) return <RefusalNotice refusal={refusal} />;
  return (
    <RefusalNotice
      refusal={{ ...refusal, title: t('commerceAuthorize.checkFailed') }}
      action={<Button type="button" variant="outline" size="sm" onClick={retry}>{t('commerceAuthorize.retry')}</Button>}
    />
  );
}

function Replaces({ store, plugin }: { store: string; plugin: string }) {
  const { t } = useTranslation();
  return (
    <Notice tone="warning" title={<TLatin text={(vars) => t('commerceAuthorize.replaces.title', vars)} values={{ store }} />}>
      <p><TLatin text={(vars) => t('commerceAuthorize.replaces.body', { ...vars, plugin })} values={{ store }} /></p>
    </Notice>
  );
}
