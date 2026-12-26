/**
 * The relay abroad (Cloudflare Realtime TURN): its key, which relay a caller
 * is given first, and links to the call check page. Beside the relay's own
 * settings (CallControlPlanePanel), for the same countries.
 */
import { useState } from 'react';
import { Copy, Globe, Loader2, Save } from 'lucide-react';
import { AdminPanel } from '@/components/admin/AdminUi';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { useToast } from '@/hooks/use-toast';
import { useTranslation, type TranslationKey } from '@/i18n';
import {
  createCallCheckLink,
  updateRtcEndpoints,
  type ForeignRelayPatch,
  type ForeignRelayView,
  type RelayRoute,
} from '@/lib/admin-calls-api';

const ROUTES: RelayRoute[] = ['own', 'cf-tls', 'cf-udp', 'cf-tcp'];
const ROUTE_LABEL: Record<RelayRoute, TranslationKey> = {
  own: 'admin.voiceVideo.control.foreignFirstOwn',
  'cf-tls': 'admin.voiceVideo.control.foreignFirstTls',
  'cf-udp': 'admin.voiceVideo.control.foreignFirstUdp',
  'cf-tcp': 'admin.voiceVideo.control.foreignFirstTcp',
};

export function ForeignRelayPanel({ relay, onSaved }: { relay: ForeignRelayView; onSaved: () => void | Promise<void> }) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const [enabled, setEnabled] = useState(relay.enabled);
  const [keyId, setKeyId] = useState(relay.key_id ?? '');
  const [secret, setSecret] = useState('');
  const [first, setFirst] = useState<RelayRoute>(relay.order[0] ?? 'own');
  const [saving, setSaving] = useState(false);
  const [link, setLink] = useState<string | null>(null);

  const usable = keyId.trim() !== '' && (secret.trim() !== '' || relay.api_token_present);

  function failed(e: unknown) {
    toast({
      title: t('admin.voiceVideo.control.saveFailed'),
      description: e instanceof Error ? e.message : String(e),
      variant: 'destructive',
    });
  }

  async function save() {
    const patch: ForeignRelayPatch = {};
    if (enabled !== relay.enabled) patch.enabled = enabled;
    if (keyId.trim() !== (relay.key_id ?? '')) patch.key_id = keyId.trim() || null;
    if (secret.trim()) patch.api_token = secret.trim();
    if (first !== relay.order[0]) patch.order = [first, ...ROUTES.filter((r) => r !== first)];
    setSaving(true);
    try {
      await updateRtcEndpoints({ foreign_relay: patch });
      setSecret('');
      toast({ title: t('admin.voiceVideo.control.networkSaved') });
      await onSaved();
    } catch (e) {
      failed(e);
    } finally {
      setSaving(false);
    }
  }

  async function makeLink() {
    try {
      const { path } = await createCallCheckLink();
      const url = `${window.location.origin}${path}`;
      setLink(url);
      await navigator.clipboard?.writeText(url).then(
        () => toast({ title: t('admin.voiceVideo.control.foreignLinkCopied') }),
        () => undefined, // the link is on the page to copy by hand
      );
    } catch (e) {
      failed(e);
    }
  }

  return (
    <AdminPanel
      icon={Globe}
      title={t('admin.voiceVideo.control.foreignTitle')}
      description={t('admin.voiceVideo.control.foreignDescription')}
      action={
        <Button size="sm" onClick={() => void save()} disabled={saving}>
          {saving ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : <Save className="me-2 h-4 w-4" />}
          {t('common.save')}
        </Button>
      }
    >
      <div className="space-y-4">
        <div className="flex items-start justify-between gap-4 rounded-md border p-3">
          <div className="space-y-1">
            <Label htmlFor="foreign-enabled">{t('admin.voiceVideo.control.foreignEnabled')}</Label>
            <p className="text-xs text-muted-foreground">{t('admin.voiceVideo.control.foreignEnabledHint')}</p>
          </div>
          <Switch id="foreign-enabled" checked={enabled} disabled={saving || (!usable && !enabled)} onCheckedChange={setEnabled} />
        </div>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="space-y-1">
            <Label htmlFor="foreign-key-id">{t('admin.voiceVideo.control.foreignKeyId')}</Label>
            <Input id="foreign-key-id" dir="ltr" autoComplete="off" value={keyId} onChange={(e) => setKeyId(e.target.value)} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="foreign-secret">{t('admin.voiceVideo.control.foreignSecret')}</Label>
            <Input
              id="foreign-secret"
              dir="ltr"
              type="password"
              autoComplete="new-password"
              value={secret}
              onChange={(e) => setSecret(e.target.value)}
              placeholder={relay.api_token_present ? '••••••••' : undefined}
            />
            <p className="text-xs text-muted-foreground">
              {relay.api_token_present && !relay.api_token_fingerprint
                ? t('admin.voiceVideo.control.turnSecretUnreadableHint')
                : relay.api_token_present
                  ? t('admin.voiceVideo.control.foreignSecretStored', { fingerprint: relay.api_token_fingerprint ?? '' })
                  : t('admin.voiceVideo.control.foreignSecretHint')}
            </p>
          </div>
        </div>
        <div className="space-y-1">
          <Label htmlFor="foreign-first">{t('admin.voiceVideo.control.foreignFirst')}</Label>
          <Select value={first} onValueChange={(v) => setFirst(v as RelayRoute)}>
            <SelectTrigger id="foreign-first"><SelectValue /></SelectTrigger>
            <SelectContent>
              {ROUTES.map((r) => <SelectItem key={r} value={r}>{t(ROUTE_LABEL[r])}</SelectItem>)}
            </SelectContent>
          </Select>
          <p className="text-xs text-muted-foreground">{t('admin.voiceVideo.control.foreignFirstHint')}</p>
        </div>
        <div className="space-y-2 rounded-md border p-3">
          <p className="text-sm font-medium">{t('admin.voiceVideo.control.foreignCheck')}</p>
          <p className="text-xs text-muted-foreground">{t('admin.voiceVideo.control.foreignCheckHint')}</p>
          <Button type="button" size="sm" variant="outline" onClick={() => void makeLink()}>
            <Copy className="me-2 h-4 w-4" />
            {t('admin.voiceVideo.control.foreignMakeLink')}
          </Button>
          {link && <Input readOnly dir="ltr" aria-label={t('admin.voiceVideo.control.foreignCheck')} value={link} onFocus={(e) => e.target.select()} />}
        </div>
      </div>
    </AdminPanel>
  );
}
