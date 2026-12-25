/**
 * ADMIN — SEO PERFORMANCE PROVIDER CARD
 *
 * Mirrors AdminBacklinksProviderCard.tsx's shape, adapted for a single
 * optional API key credential instead of login+password (Google PageSpeed
 * Insights authenticates with one API key and works keyless at a lower
 * shared quota). Talks exclusively to `/api/admin/providers/seo-performance`,
 * which returns a redacted view (`hasCredentials`) and never the stored key
 * itself.
 */

import { useCallback, useEffect, useState } from 'react';
import { Gauge, CheckCircle2, XCircle, Loader2, ShieldCheck } from 'lucide-react';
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
  adminGetPerformanceProvider, adminSavePerformanceProvider, adminDeletePerformanceProvider, adminTestPerformanceProvider,
  type AdminPerformanceProviderInfo, type AdminPerformanceTestResult,
} from '@/lib/api';
import { ConfirmRemoveDialog } from './ConfirmRemoveDialog';
import { SettingsUnread } from './SettingsUnread';
import { refusalText } from '@/lib/refusedFields';

export function AdminPerformanceProviderCard() {
  const { toast } = useToast();
  const { t } = useTranslation();
  const [info, setInfo] = useState<AdminPerformanceProviderInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [removeOpen, setRemoveOpen] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [testResult, setTestResult] = useState<AdminPerformanceTestResult | null>(null);

  // Form state. `apiKey` always starts empty — the stored secret is never
  // fetched, cached or rendered.
  const [apiKey, setApiKey] = useState('');
  const [enabled, setEnabled] = useState(true);

  const keyKept = info?.hasCredentials === true;

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setInfo(await adminGetPerformanceProvider());
    } catch {
      setInfo(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const openDialog = () => {
    setApiKey('');
    setEnabled(info?.enabled ?? true);
    setDialogOpen(true);
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      const next = await adminSavePerformanceProvider({
        providerName: 'pagespeed',
        enabled,
        ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
      });
      setInfo(next);
      setApiKey('');
      setDialogOpen(false);
      toast({ title: t('adminPages.plugins.seo.performance.saved') });
    } catch (err) {
      toast({
        title: t('adminPages.plugins.seo.performance.saveFailed'),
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
      setTestResult(await adminTestPerformanceProvider());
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
      setInfo(await adminDeletePerformanceProvider());
      setTestResult(null);
      toast({ title: t('adminPages.plugins.seo.performance.removed') });
    } catch (err) {
      toast({
        title: t('adminPages.plugins.seo.performance.removeFailed'),
        description: refusalText(err, t, t('adminPages.plugins.seo.unknownError')),
        variant: 'destructive',
      });
    } finally {
      setRemoving(false);
    }
  };

  return (
    <Card className="bg-card border-border" data-testid="admin-performance-provider-card">
      <CardHeader className="pb-3">
        <div className="flex items-start justify-between gap-2">
          <CardTitle className="text-sm flex items-center gap-2 text-foreground">
            <Gauge className="h-4 w-4 text-primary" />
            {t('adminPages.plugins.seo.performance.title')}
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
                <span className="text-foreground font-medium">Google PageSpeed Insights</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground">{t('adminPages.plugins.seo.apiKey')}</span>
                {info?.hasCredentials ? (
                  <span className="flex items-center gap-1 text-emerald-500" data-testid="performance-credential-saved">
                    <ShieldCheck className="h-3 w-3" /> {t('adminPages.plugins.seo.keySaved')}
                  </span>
                ) : (
                  <span className="text-muted-foreground">{t('adminPages.plugins.seo.keyless')}</span>
                )}
              </div>
            </div>

            {testResult && (
              <div
                className={`rounded-md border p-2 text-xs ${testResult.success ? 'border-emerald-500/40 text-emerald-500' : 'border-destructive/40 text-destructive'}`}
                data-testid="performance-test-result"
              >
                {testResult.success ? (
                  <span className="flex items-center gap-1">
                    <CheckCircle2 className="h-3 w-3" /> {t('adminPages.plugins.seo.connectionOk', { ms: testResult.latencyMs ?? 0 })}
                  </span>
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
              <Gauge className="h-4 w-4 text-primary" /> {t('adminPages.plugins.seo.performance.configureTitle')}
            </DialogTitle>
            <DialogDescription className="text-xs">
              {t('adminPages.plugins.seo.pagespeedHint')}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="performance-api-key" className="text-xs">{t('adminPages.plugins.seo.googleApiKey')}</Label>
              <Input
                id="performance-api-key"
                type="password"
                autoComplete="off"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder={keyKept ? t('adminPages.plugins.seo.keepKey') : t('adminPages.plugins.seo.optional')}
              />
              {keyKept && (
                <p className="flex items-center gap-1 text-[11px] text-emerald-500">
                  <ShieldCheck className="h-3 w-3" /> {t('adminPages.plugins.seo.keySaved')}
                </p>
              )}
            </div>

            <div className="flex items-center justify-between rounded-md border border-border px-3 py-2">
              <Label htmlFor="performance-enabled" className="text-xs">{t('adminPages.plugins.seo.enabled')}</Label>
              <Switch id="performance-enabled" checked={enabled} onCheckedChange={setEnabled} />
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
        title={t('adminProviders.confirmRemove.title', { name: t('adminPages.plugins.seo.performance.title') })}
        description={t('adminProviders.confirmRemove.credentials')}
        onConfirm={() => void handleDisable()}
      />
    </Card>
  );
}
