/**
 * ADMIN — SEO RANK TRACKING PROVIDER CARD
 *
 * Mirrors AdminBacklinksProviderCard.tsx's shape. Talks exclusively to
 * `/api/admin/providers/seo-rank-tracking`, which returns a redacted view
 * (`hasCredentials`) and never the stored credential itself.
 */

import { useCallback, useEffect, useState } from 'react';
import { LineChart, CheckCircle2, XCircle, Loader2, ShieldCheck, Wallet } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useToast } from '@/hooks/use-toast';
import { useTranslation } from '@/i18n';
import {
  adminGetRankTrackingProvider, adminSaveRankTrackingProvider, adminDeleteRankTrackingProvider, adminTestRankTrackingProvider,
  type AdminRankTrackingProviderInfo, type AdminRankTrackingTestResult,
} from '@/lib/api';
import { ConfirmRemoveDialog } from './ConfirmRemoveDialog';
import { SettingsUnread } from './SettingsUnread';
import { refusalText } from '@/lib/refusedFields';

export function AdminRankTrackingProviderCard() {
  const { toast } = useToast();
  const { t } = useTranslation();
  const [info, setInfo] = useState<AdminRankTrackingProviderInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [removeOpen, setRemoveOpen] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [testResult, setTestResult] = useState<AdminRankTrackingTestResult | null>(null);

  // Form state. `password` always starts empty — the stored secret is never
  // fetched, cached or rendered.
  const [login, setLogin] = useState('');
  const [password, setPassword] = useState('');
  const [enabled, setEnabled] = useState(true);

  const passwordKept = info?.hasCredentials === true;

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setInfo(await adminGetRankTrackingProvider());
    } catch {
      setInfo(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const openDialog = () => {
    setLogin(info?.login ?? '');
    setPassword('');
    setEnabled(info?.enabled ?? true);
    setDialogOpen(true);
  };

  const handleSave = async () => {
    if (!login.trim()) {
      toast({ title: t('adminPages.plugins.seo.loginRequired'), description: t('adminPages.plugins.seo.loginRequiredHint'), variant: 'destructive' });
      return;
    }
    if (!passwordKept && !password.trim()) {
      toast({ title: t('adminPages.plugins.seo.passwordRequired'), description: t('adminPages.plugins.seo.passwordRequiredHint'), variant: 'destructive' });
      return;
    }
    setSaving(true);
    try {
      const next = await adminSaveRankTrackingProvider({
        providerName: 'dataforseo',
        enabled,
        login: login.trim(),
        ...(password.trim() ? { password: password.trim() } : {}),
      });
      setInfo(next);
      setPassword('');
      setDialogOpen(false);
      toast({ title: t('adminPages.plugins.seo.rank.saved') });
    } catch (err) {
      toast({
        title: t('adminPages.plugins.seo.rank.saveFailed'),
        description: refusalText(err, t, t('adminPages.plugins.seo.unknownError')),
        variant: 'destructive',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      setTestResult(await adminTestRankTrackingProvider());
    } catch (err) {
      setTestResult({
        success: false,
        provider: info?.providerName ?? 'unknown',
        error: refusalText(err, t, t('adminPages.plugins.seo.testFailed')),
      });
    } finally {
      setTesting(false);
    }
  };

  const handleDisable = async () => {
    setRemoving(true);
    try {
      setInfo(await adminDeleteRankTrackingProvider());
      setTestResult(null);
      toast({ title: t('adminPages.plugins.seo.rank.removed') });
    } catch (err) {
      toast({
        title: t('adminPages.plugins.seo.rank.removeFailed'),
        description: refusalText(err, t, t('adminPages.plugins.seo.unknownError')),
        variant: 'destructive',
      });
    } finally {
      setRemoving(false);
    }
  };

  return (
    <Card className="bg-card border-border" data-testid="admin-rank-tracking-provider-card">
      <CardHeader className="pb-3">
        <div className="flex items-start justify-between gap-2">
          <CardTitle className="text-sm flex items-center gap-2 text-foreground">
            <LineChart className="h-4 w-4 text-primary" />
            {t('adminPages.plugins.seo.rank.title')}
          </CardTitle>
          {info && (
            <div className="flex items-center gap-1.5">
              <Badge variant={info.configured ? 'default' : 'outline'} className="text-[10px]">
                {info.configured ? t('adminPages.plugins.seo.configured') : t('adminPages.plugins.seo.notConfigured')}
              </Badge>
              <Badge variant={info.enabled ? 'default' : 'secondary'} className="text-[10px]">
                {info.enabled ? t('adminPages.plugins.seo.enabled') : t('adminPages.plugins.seo.disabled')}
              </Badge>
            </div>
          )}
        </div>
      </CardHeader>

      <CardContent className="space-y-3">
        {loading ? (
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <Loader2 className="h-3.5 w-3.5 animate-spin" /> {t('adminPages.plugins.seo.loading')}
          </div>
        ) : !info ? (
          <SettingsUnread failed onRetry={() => void load()} />
        ) : (
          <>
            <div className="space-y-1.5 text-xs">
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground">{t('adminPages.plugins.seo.vendor')}</span>
                <span className="text-foreground font-medium">DataForSEO</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground">{t('adminPages.plugins.seo.login')}</span>
                <span className="text-foreground">{info?.login ?? '—'}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground">{t('adminPages.plugins.seo.credential')}</span>
                {info?.hasCredentials ? (
                  <span className="flex items-center gap-1 text-emerald-500" data-testid="rank-tracking-credential-saved">
                    <ShieldCheck className="h-3 w-3" /> {t('adminPages.plugins.seo.credentialSaved')}
                  </span>
                ) : (
                  <span className="text-muted-foreground">{t('adminPages.plugins.seo.notSet')}</span>
                )}
              </div>
            </div>

            {testResult && (
              <div
                className={`rounded-md border p-2 text-xs ${testResult.success ? 'border-emerald-500/40 text-emerald-500' : 'border-destructive/40 text-destructive'}`}
                data-testid="rank-tracking-test-result"
              >
                {testResult.success ? (
                  <div className="space-y-0.5">
                    <span className="flex items-center gap-1">
                      <CheckCircle2 className="h-3 w-3" /> {t('adminPages.plugins.seo.connectionOk', { ms: testResult.latencyMs ?? 0 })}
                    </span>
                    <span className="flex items-center gap-1 text-foreground">
                      <Wallet className="h-3 w-3" /> {t('adminPages.plugins.seo.balance', { amount: testResult.balance ?? '—', currency: testResult.currency ?? 'USD' })}
                    </span>
                  </div>
                ) : (
                  <span className="flex items-center gap-1">
                    <XCircle className="h-3 w-3" /> {testResult.error ?? t('adminPages.plugins.seo.connectionFailed')}
                  </span>
                )}
              </div>
            )}

            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" onClick={openDialog}>{t('adminPages.plugins.seo.configure')}</Button>
              <Button size="sm" variant="outline" onClick={handleTest} disabled={testing || !info?.configured}>
                {testing ? <Loader2 className="h-3.5 w-3.5 animate-spin me-1" /> : null}
                {t('adminPages.plugins.seo.testConnection')}
              </Button>
              {info?.configured && (
                <Button size="sm" variant="ghost" className="text-destructive" onClick={() => setRemoveOpen(true)} disabled={removing}>
                  {t('adminPages.plugins.seo.remove')}
                </Button>
              )}
            </div>
          </>
        )}
      </CardContent>

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-sm">
              <LineChart className="h-4 w-4 text-primary" /> {t('adminPages.plugins.seo.rank.configureTitle')}
            </DialogTitle>
            <DialogDescription className="text-xs">
              {t('adminPages.plugins.seo.dataforseoHint')}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="rank-tracking-login" className="text-xs">{t('adminPages.plugins.seo.login')}</Label>
              <Input
                id="rank-tracking-login"
                autoComplete="off"
                value={login}
                onChange={(e) => setLogin(e.target.value)}
                placeholder="you@example.com"
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="rank-tracking-password" className="text-xs">{t('adminPages.plugins.seo.password')}</Label>
              <Input
                id="rank-tracking-password"
                type="password"
                autoComplete="off"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={passwordKept ? t('adminPages.plugins.seo.keepPassword') : t('adminPages.plugins.seo.required')}
              />
              {passwordKept && (
                <p className="flex items-center gap-1 text-[11px] text-emerald-500">
                  <ShieldCheck className="h-3 w-3" /> {t('adminPages.plugins.seo.credentialSaved')}
                </p>
              )}
            </div>

            <div className="flex items-center justify-between rounded-md border border-border px-3 py-2">
              <Label htmlFor="rank-tracking-enabled" className="text-xs">{t('adminPages.plugins.seo.enabled')}</Label>
              <Switch id="rank-tracking-enabled" checked={enabled} onCheckedChange={setEnabled} />
            </div>
          </div>

          <DialogFooter>
            <Button size="sm" variant="ghost" onClick={() => setDialogOpen(false)}>{t('adminPages.plugins.seo.cancel')}</Button>
            <Button size="sm" onClick={handleSave} disabled={saving}>
              {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin me-1" /> : null} {t('adminPages.plugins.seo.save')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmRemoveDialog
        open={removeOpen}
        onOpenChange={setRemoveOpen}
        title={t('adminProviders.confirmRemove.title', { name: t('adminPages.plugins.seo.rank.title') })}
        description={t('adminProviders.confirmRemove.credentials')}
        onConfirm={() => void handleDisable()}
      />
    </Card>
  );
}
