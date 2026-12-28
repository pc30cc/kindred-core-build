import { bridgeProviders } from './providers';
import { SHIPS_IRAN_KIT } from '../../../shared/buildBrand';
import { bridgeProviderLabel } from './providerLabel';
import { InternationalWidgetStatus } from './InternationalWidgetStatus';
import { AiReplyPanel } from './AiReplyPanel';
import { SiteListsPanel } from './SiteListsPanel';
import { DirectoryPanel } from './DirectoryPanel';
import type { BridgeBatchDraft } from '../../../shared/widgetBridge';
import { SingleSitePanel, type SingleSiteDraft } from './SingleSitePanel';
import { BatchPanel } from './BatchPanel';
import { LivePanel } from './LivePanel';
import { RoutePanel } from './RoutePanel';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useEffect, useRef, useState } from 'react';
import { useQueryClient, useMutation } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { useTranslation, type TranslationKey } from '@/i18n';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { AlertCircle, Loader2, Trash2, ExternalLink, Settings2 } from 'lucide-react';
import { useBridgeSettings, useBridgeContacts } from './hooks';
import { bridgeRequest, type BridgeSettings, type BridgeProvider, type BridgeSelectors } from './api';

export function BridgeErrorNotice({ error }: { error: unknown }) {
  const { t } = useTranslation();
  const code = error instanceof Error ? error.message : 'bridge_unavailable';
  const known = ['bridge_unavailable','bridge_database_must_be_separate','bridge_workspace_forbidden',
    'provider_site_blocked','invalid_contact','save_settings_or_duplicate_site','bridge_disabled_or_queue_full','public_https_required','invalid_settings'];
  const key = known.includes(code) ? code : 'bridge_unavailable';
  return <p role="alert" className="flex items-start gap-2 rounded-lg bg-destructive/10 p-3 text-sm text-destructive">
    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />{t(`widgetBridge.errors.${key}` as TranslationKey)}
  </p>;
}

const selectorFields: Array<keyof BridgeSelectors> = ['frame','root','launcher','start','name','email','phone','formSubmit','composer','send','inbound','outbound','messageIdAttribute'];

export function WidgetBridgeSettingsPanel({ workspaceId, slug }: { workspaceId: string; slug: string }) {
  const { t, dir } = useTranslation();
  const qc = useQueryClient();
  const settings = useBridgeSettings(workspaceId);
  const [form, setForm] = useState<BridgeSettings>({ enabled: false, identity: { name: '', email: '', phone: '' }, allowedProviders: [...bridgeProviders], roundSize: 1, intervalSeconds: 30 });
  const [dirty, setDirty] = useState(false);
  const [url, setUrl] = useState('');
  const [name, setName] = useState('');
  const [provider, setProvider] = useState<BridgeProvider>('auto');
  const [selectors, setSelectors] = useState<BridgeSelectors>({});
  const [followup, setFollowup] = useState<BridgeBatchDraft | null>(null);
  const [advanced, setAdvanced] = useState(false);
  const [tab, setTab] = useState<string | null>(null);
  const [single, setSingle] = useState<SingleSiteDraft | null>(null);
  const controls = useRef<HTMLDivElement>(null);
  const viewer = useRef<HTMLDivElement>(null);
  const showBatches = () => { setSingle(null); setTab('send'); };
  const prepareDraft = (draft: BridgeBatchDraft) => { setFollowup(draft); showBatches(); };
  useEffect(() => {
    if (single && tab === 'send') controls.current?.scrollIntoView?.({ block: 'start' });
  }, [single, tab]);
  useEffect(() => {
    if (settings.data && !dirty) setForm({
      enabled: settings.data.settings.enabled,
      allowedProviders: (settings.data.settings.allowedProviders ?? [...bridgeProviders]).filter(id => bridgeProviders.includes(id)),
      roundSize: settings.data.settings.roundSize ?? 1,
      intervalSeconds: settings.data.settings.intervalSeconds ?? 30,
      identity: { name: '', email: '', phone: '', ...settings.data.settings.identity },
    });
  }, [settings.data, dirty]);
  const contacts = useBridgeContacts(workspaceId, !!settings.data);
  const invalidate = () => {
    void qc.invalidateQueries({ queryKey: ['widget-bridge-settings'] });
    void qc.invalidateQueries({ queryKey: ['widget-bridge-contacts'] });
    void qc.invalidateQueries({ queryKey: ['widget-bridge-batches'] });
    void qc.invalidateQueries({ queryKey: ['widget-bridge-site-lists'] });
    void qc.invalidateQueries({ queryKey: ['widget-bridge-directory'] });
  };
  const latestForm = useRef(form);
  latestForm.current = form;
  const save = useMutation({
    mutationFn: (sent: BridgeSettings) => bridgeRequest<{ settings: BridgeSettings }>(workspaceId, '/settings', 'PUT', sent),
    onSuccess: (saved, sent) => {
      qc.setQueriesData({ predicate: ({ queryKey }) => queryKey[0] === 'widget-bridge-settings' && queryKey[2] === workspaceId }, saved);
      // A change made while it was being saved waits for its own save.
      if (latestForm.current === sent) setDirty(false);
      invalidate();
    },
  });
  const create = useMutation({
    mutationFn: () => bridgeRequest(workspaceId, '/contacts', 'POST', {
      url, ...(name.trim() ? { name: name.trim() } : {}), provider, selectors, enabled: true,
    }),
    onSuccess: () => { setUrl(''); setName(''); setSelectors({}); invalidate(); },
  });
  const change = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) => bridgeRequest(workspaceId, `/contacts/${id}`, 'PATCH', { enabled }),
    onSuccess: invalidate,
  });
  const remove = useMutation({
    mutationFn: (id: string) => bridgeRequest(workspaceId, `/contacts/${id}`, 'DELETE'),
    onSuccess: invalidate,
  });
  const purge = useMutation({
    mutationFn: () => bridgeRequest(workspaceId, '/settings', 'DELETE'),
    onSuccess: () => { setDirty(false); invalidate(); },
  });
  if (settings.isPending) return <p className="p-4"><Loader2 className="h-5 w-5 animate-spin" /></p>;
  if (settings.error) return <BridgeErrorNotice error={settings.error} />;
  const current = tab ?? (settings.data?.settings.identity?.name ? 'lists' : 'settings');
  // A directory may have an adapter even when the workspace hasn't enabled it.
  const sendBlock = SHIPS_IRAN_KIT ? undefined : (selected: BridgeProvider): TranslationKey | null => {
    if (dirty) return 'widgetBridge.single.unsaved';
    if (!settings.data?.settings.enabled) return 'widgetBridge.single.off';
    if (selected !== 'auto' && !settings.data.settings.allowedProviders?.includes(selected)) return 'widgetBridge.single.disallowed';
    return null;
  };
  return <div className="space-y-6" dir={dir}>
    <Tabs value={current} onValueChange={setTab} dir={dir}>
      <TabsList className="flex h-auto w-full flex-wrap justify-start gap-1">
        <TabsTrigger value="lists">{t('widgetBridge.tabs.lists')}</TabsTrigger>
        <TabsTrigger value="send">{t('widgetBridge.tabs.send')}</TabsTrigger>
        <TabsTrigger value="sites">{t('widgetBridge.tabs.sites')}</TabsTrigger>
        <TabsTrigger value="settings">{t('widgetBridge.tabs.settings')}</TabsTrigger>
      </TabsList>
      {/* Every tab stays mounted (forceMount), so drafts survive switching tabs. */}
      <TabsContent value="lists" forceMount className="mt-4 space-y-6 data-[state=inactive]:hidden">
        <DirectoryPanel workspaceId={workspaceId} onPrepare={prepareDraft} onStarted={showBatches} sendBlock={sendBlock}
          onReview={SHIPS_IRAN_KIT ? undefined : draft => { setSingle(draft); setTab('send'); }} />
        <SiteListsPanel workspaceId={workspaceId} onPrepare={prepareDraft} />
        <AiReplyPanel workspaceId={workspaceId} onPrepare={urls => prepareDraft({ urls })} />
      </TabsContent>
      <TabsContent value="send" forceMount className="mt-4 grid gap-6 data-[state=inactive]:hidden xl:grid-cols-2">
        <div ref={controls} className="min-w-0 scroll-mt-20 space-y-4">
          {!SHIPS_IRAN_KIT && single && <>
            <SingleSitePanel key={single.provider + single.url} workspaceId={workspaceId} draft={single}
              settings={settings.data.settings} dirty={dirty} onSettings={() => setTab('settings')}
              onBack={() => { setSingle(null); setTab('lists'); }}
              onWatch={() => viewer.current?.scrollIntoView?.({ block: 'nearest' })} />
            <Button type="button" variant="ghost" size="sm" onClick={showBatches}>{t('widgetBridge.single.history')}</Button>
          </>}
          <div hidden={!!single} className="space-y-6">
            {!SHIPS_IRAN_KIT && <Button type="button" variant="outline" onClick={() => setTab('lists')}>{t('widgetBridge.single.choose')}</Button>}
            <RoutePanel workspaceId={workspaceId} />
            <BatchPanel followup={followup} workspaceId={workspaceId} sendBlock={sendBlock} enabled={!dirty && !!settings.data?.settings.enabled && form.allowedProviders.length>0} />
          </div>
        </div>
        <div ref={viewer} className={SHIPS_IRAN_KIT ? 'contents' : 'min-w-0 scroll-mt-20 self-start xl:sticky xl:top-20'}>
          <LivePanel workspaceId={workspaceId} active={current === 'send'} selection={single} />
        </div>
      </TabsContent>
      <TabsContent value="sites" forceMount className="mt-4 space-y-6 data-[state=inactive]:hidden">
        <form className="space-y-4 rounded-xl border p-5" onSubmit={event => { event.preventDefault(); create.mutate(); }}>
          <h2 className="font-semibold">{t('widgetBridge.addSite')}</h2>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2"><Label htmlFor="bridge-url">{t('widgetBridge.siteUrl')}</Label>
              <Input id="bridge-url" dir="ltr" data-latin-digits type="url" placeholder="https://example.com" required value={url} maxLength={2048} onChange={event => setUrl(event.target.value)} /></div>
            <div className="space-y-2"><Label htmlFor="bridge-site-name">{t('widgetBridge.siteName')}</Label>
              <Input id="bridge-site-name" value={name} maxLength={200} onChange={event => setName(event.target.value)} placeholder={t('widgetBridge.domainDefault')} /></div>
          </div>
          <div className="space-y-2"><Label htmlFor="bridge-provider">{t('widgetBridge.provider')}</Label>
            <select id="bridge-provider" className="h-10 w-full rounded-md border bg-background px-3" value={provider}
              onChange={event => { const value = event.target.value as BridgeProvider; setProvider(value); setAdvanced(value === 'custom'); }}>
              <option value="auto">{t('widgetBridge.auto')}</option>{bridgeProviders.map(value => <option key={value} value={value}>{bridgeProviderLabel(value, t)}</option>)}
            </select>
            <p className="text-xs text-muted-foreground">{t('widgetBridge.supported')}</p>
          </div>
          {SHIPS_IRAN_KIT && <Button type="button" variant="ghost" onClick={() => setAdvanced(!advanced)}><Settings2 className="me-2 h-4 w-4" />{t('widgetBridge.advanced')}</Button>}
          {SHIPS_IRAN_KIT && advanced && <div className="grid gap-3 rounded-lg bg-muted/30 p-4 sm:grid-cols-2">
            <p className="text-xs text-muted-foreground sm:col-span-2">{t('widgetBridge.selectorsHelp')}</p>
            {selectorFields.map(field => <div key={field} className="space-y-1">
              <Label htmlFor={`bridge-selector-${field}`}>{t(`widgetBridge.selectors.${field}`)}</Label>
              <Input id={`bridge-selector-${field}`} dir="ltr" data-latin-digits value={selectors[field] || ''} maxLength={300}
                onChange={event => setSelectors(current => { const next = { ...current }; if (event.target.value) next[field] = event.target.value; else delete next[field]; return next; })} />
            </div>)}
          </div>}
          <Button type="submit" disabled={create.isPending || !settings.data || !settings.data.settings.identity.name}>{t('widgetBridge.addSite')}</Button>
          {create.error && <BridgeErrorNotice error={create.error} />}
        </form>
        <div className="rounded-xl border p-5">
          <div className="mb-4 flex items-center justify-between gap-3"><h2 className="font-semibold">{t('widgetBridge.sites')}</h2>
            <Button variant="outline" asChild><Link to={`/${slug}/inbox/widget-bridge`}>{t('widgetBridge.openInbox')}<ExternalLink className="ms-2 h-4 w-4" /></Link></Button>
          </div>
          {contacts.error && <BridgeErrorNotice error={contacts.error} />}
          {!contacts.data?.contacts.length && <p className="text-sm text-muted-foreground">{t('widgetBridge.empty')}</p>}
          {contacts.data?.contacts.map(contact => <div key={contact.id} className="flex flex-wrap items-center gap-3 border-t py-3">
            <div className="min-w-0 flex-1"><p className="truncate font-medium">{contact.name}</p><p dir="ltr" data-latin-digits className="truncate text-xs text-muted-foreground">{contact.url}</p>
              <p className="mt-1 text-xs text-muted-foreground">{t(`widgetBridge.status.${contact.status}` as TranslationKey)}</p></div>
            <Switch aria-label={t('widgetBridge.toggleSite')} disabled={change.isPending || contact.deleting} checked={contact.enabled}
              onCheckedChange={enabled => change.mutate({ id: contact.id, enabled })} />
            <Button variant="ghost" size="icon" disabled={remove.isPending || contact.deleting} aria-label={t('widgetBridge.deleteSite')}
              onClick={() => { if (window.confirm(t('widgetBridge.deleteConfirm'))) remove.mutate(contact.id); }}><Trash2 className="h-4 w-4 text-destructive" /></Button>
          </div>)}
          {contacts.hasNextPage && <Button variant="outline" disabled={contacts.isFetchingNextPage} onClick={() => void contacts.fetchNextPage()}>{t('widgetBridge.moreSites')}</Button>}
          {(change.error || remove.error) && <BridgeErrorNotice error={change.error || remove.error} />}
          <p className="mt-3 text-xs text-muted-foreground">{t('widgetBridge.isolation')}</p>
        </div>
      </TabsContent>
      <TabsContent value="settings" forceMount className="mt-4 space-y-6 data-[state=inactive]:hidden">
        <div className="rounded-xl border p-5">
          <p className="mb-4 text-sm text-muted-foreground">{t('widgetBridge.description')}</p>
          <div className="flex items-center gap-3">
            <Switch id="bridge-enabled" checked={form.enabled} onCheckedChange={enabled => { setDirty(true); setForm({ ...form, enabled }); }} />
            <Label htmlFor="bridge-enabled">{t('widgetBridge.enabled')}</Label>
          </div>
          <div className="mt-5 grid gap-4 sm:grid-cols-3">
            {(['name','email','phone'] as const).map(field => <div key={field} className="space-y-2">
              <Label htmlFor={`bridge-identity-${field}`}>{t(`widgetBridge.identity.${field}`)}</Label>
              <Input id={`bridge-identity-${field}`} type={field === 'email' ? 'email' : 'text'}
                value={form.identity[field]} maxLength={field === 'name' ? 200 : field === 'email' ? 254 : 40}
                onChange={event => { setDirty(true); setForm({ ...form, identity: { ...form.identity, [field]: event.target.value } }); }} />
            </div>)}
          </div>
          <fieldset className="mt-5 space-y-3"><legend className="text-sm font-medium">{t('widgetBridge.allowedProviders')}</legend>
            <p className="text-xs text-muted-foreground">{t('widgetBridge.allowedProvidersHelp')}</p>
            <div className="flex flex-wrap gap-4">{bridgeProviders.map(value => <label key={value} className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={form.allowedProviders.includes(value)} onChange={event => {
                setDirty(true); setForm({ ...form, allowedProviders: event.target.checked ? [...form.allowedProviders,value] : form.allowedProviders.filter(p => p!==value) });
              }} />{bridgeProviderLabel(value, t)}
            </label>)}</div>
          </fieldset>
          {!SHIPS_IRAN_KIT && <InternationalWidgetStatus />}
          <div className="mt-5 grid gap-4 sm:grid-cols-2">
            <div className="space-y-2"><Label htmlFor="bridge-round-size">{t('widgetBridge.pacing.roundSize')}</Label>
              <Input id="bridge-round-size" type="number" min={1} max={50} value={form.roundSize}
                onChange={event => { setDirty(true); setForm({ ...form, roundSize: Number(event.target.value) }); }} /></div>
            <div className="space-y-2"><Label htmlFor="bridge-interval">{t('widgetBridge.pacing.interval')}</Label>
              <Input id="bridge-interval" type="number" min={0} max={3600} value={form.intervalSeconds}
                onChange={event => { setDirty(true); setForm({ ...form, intervalSeconds: Number(event.target.value) }); }} /></div>
          </div>
          <p className="mt-3 text-sm text-muted-foreground">{t('widgetBridge.pacing.help')}</p>
          <p className="mt-3 text-xs text-muted-foreground">{t('widgetBridge.settingsChangeNotice')}</p>
          <Button className="mt-4" disabled={save.isPending || !form.identity.name.trim() || !Number.isInteger(form.roundSize) || form.roundSize<1 || form.roundSize>50 || !Number.isInteger(form.intervalSeconds) || form.intervalSeconds<0 || form.intervalSeconds>3600} onClick={() => save.mutate(form)}>{t('widgetBridge.save')}</Button>
          {single && <Button type="button" variant="outline" className="ms-2 mt-4" onClick={() => setTab('send')}>{t('widgetBridge.single.back')}</Button>}
          {save.isSuccess && !dirty && <p role="status" className="mt-2 text-sm text-success">{t('widgetBridge.saved')}</p>}
          {save.error && <BridgeErrorNotice error={save.error} />}
        </div>
        <div className="rounded-xl border border-destructive/40 p-5">
          <Button variant="destructive" className="mt-4" disabled={purge.isPending}
            onClick={() => { if (window.confirm(t('widgetBridge.purgeConfirm'))) purge.mutate(); }}>{t('widgetBridge.purge')}</Button>
          {purge.error && <BridgeErrorNotice error={purge.error} />}
        </div>
      </TabsContent>
    </Tabs>
  </div>;
}
