/**
 * DeploymentUrlsSection
 * ----------------------
 * Super-admin UI for managing the four widget URL bases that drive embed code,
 * loader, manifest, runtime asset, and API bootstrap. This is the single source
 * of truth — workspace install snippets and backend public widget config all
 * read from these values.
 */

import { useEffect, useMemo, useState } from 'react';
import { AdminPanel } from '@/components/admin/AdminUi';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Textarea } from '@/components/ui/textarea';

import { useWorkspaces } from '@/hooks/useWorkspace';
import {
  Globe, Link2, Server, Code2, Copy, Check, AlertTriangle,
  CheckCircle2, XCircle, Loader2, RefreshCw, PlayCircle,
} from 'lucide-react';
import { toast } from '@/hooks/use-toast';
import {
  resolveWidgetUrls,
  buildWidgetEmbedSnippet,
  type ResolvedWidgetUrls,
} from '@/lib/widgetEmbed';
import {
  testWidgetUrl,
  type WidgetUrlTestKind,
  type WidgetUrlTestResult,
} from '@/lib/widget-admin-api';
import type { WidgetPlatformSettings } from '@/hooks/useWidgetPlatformSettings';
import { useTranslation, type TranslationKey } from '@/i18n';
import { fieldProblemText } from '@/lib/refusedFields';
import { changedFieldProblems } from '../../../../shared/platformFields';
import { useUnsavedChanges } from '@/features/unsaved/unsavedChanges';

interface Props {
  settings: WidgetPlatformSettings;
  onSave: (patch: Partial<WidgetPlatformSettings>) => void;
  saving?: boolean;
}

interface UrlField {
  key: keyof WidgetPlatformSettings;
  placeholder: string;
  icon: React.ComponentType<{ className?: string }>;
}

const URL_FIELDS: UrlField[] = [
  {
    key: 'widget_loader_base_url',
    placeholder: 'https://widget.yourdomain.com',
    icon: Link2,
  },
  {
    key: 'widget_asset_base_url',
    placeholder: 'https://widget.yourdomain.com',
    icon: Globe,
  },
  {
    key: 'widget_public_base_url',
    placeholder: 'https://widget.yourdomain.com',
    icon: Globe,
  },
  {
    key: 'widget_api_base_url',
    placeholder: 'https://api.yourdomain.com',
    icon: Server,
  },
];

type TestState = {
  loading: boolean;
  result: WidgetUrlTestResult | null;
};

function StatusBadge({ status }: { status?: WidgetUrlTestResult['status'] | 'idle' }) {
  const { t } = useTranslation();
  if (!status || status === 'idle') return <Badge variant="outline" className="text-xs">{t('admin.widgetSettingsPage.urls.status.idle' as TranslationKey)}</Badge>;
  if (status === 'success') return <Badge className="text-xs gap-1"><CheckCircle2 className="h-3 w-3" />{t('admin.widgetSettingsPage.urls.status.success' as TranslationKey)}</Badge>;
  if (status === 'warning') return <Badge variant="secondary" className="text-xs gap-1"><AlertTriangle className="h-3 w-3" />{t('admin.widgetSettingsPage.urls.status.warning' as TranslationKey)}</Badge>;
  return <Badge variant="destructive" className="text-xs gap-1"><XCircle className="h-3 w-3" />{t('admin.widgetSettingsPage.urls.status.failed' as TranslationKey)}</Badge>;
}

export function DeploymentUrlsSection({ settings, onSave, saving }: Props) {
  const { t } = useTranslation();
  // Local draft so admins can edit multiple fields then save once.
  const [draft, setDraft] = useState({
    widget_loader_base_url: settings.widget_loader_base_url || '',
    widget_asset_base_url: settings.widget_asset_base_url || '',
    widget_public_base_url: settings.widget_public_base_url || '',
    widget_api_base_url: settings.widget_api_base_url || '',
    embed_header_comment: settings.embed_header_comment || '',
    embed_footer_comment: settings.embed_footer_comment || '',
  });
  const [tests, setTests] = useState<Record<WidgetUrlTestKind, TestState>>({
    loader: { loading: false, result: null },
    manifest: { loading: false, result: null },
    runtime: { loading: false, result: null },
    stylesheet: { loading: false, result: null },
    api_bootstrap: { loading: false, result: null },
    realtime: { loading: false, result: null },
  });
  const [copied, setCopied] = useState(false);

  // Workspace picker for the admin's own embed preview. Defaults to the first
  // workspace the admin belongs to so they can copy a working snippet without
  // hand-editing YOUR_WORKSPACE_ID.
  const { data: adminWorkspaces } = useWorkspaces();
  const [previewWorkspaceId, setPreviewWorkspaceId] = useState<string>('');
  useEffect(() => {
    if (!previewWorkspaceId && adminWorkspaces && adminWorkspaces.length > 0) {
      setPreviewWorkspaceId(adminWorkspaces[0].id);
    }
  }, [adminWorkspaces, previewWorkspaceId]);

  // Re-sync draft when settings reload (e.g. after save).
  useEffect(() => {
    setDraft({
      widget_loader_base_url: settings.widget_loader_base_url || '',
      widget_asset_base_url: settings.widget_asset_base_url || '',
      widget_public_base_url: settings.widget_public_base_url || '',
      widget_api_base_url: settings.widget_api_base_url || '',
      embed_header_comment: settings.embed_header_comment || '',
      embed_footer_comment: settings.embed_footer_comment || '',
    });
  }, [settings.id, settings.updated_at]);

  // Live preview is computed from the local draft so the admin sees results
  // before saving. Persisted source of truth comes from `settings`.
  const urls: ResolvedWidgetUrls = useMemo(
    () => resolveWidgetUrls(draft, window.location.origin),
    [draft],
  );

  const embedSnippet = useMemo(
    () => buildWidgetEmbedSnippet(urls, {
      variant: 'script',
      workspaceId: previewWorkspaceId || 'YOUR_WORKSPACE_ID',
      headerComment: draft.embed_header_comment,
      footerComment: draft.embed_footer_comment,
    }),
    [urls, previewWorkspaceId, draft.embed_header_comment, draft.embed_footer_comment],
  );

  const isDirty = useMemo(() => {
    return (
      (draft.widget_loader_base_url || '') !== (settings.widget_loader_base_url || '') ||
      (draft.widget_asset_base_url || '') !== (settings.widget_asset_base_url || '') ||
      (draft.widget_public_base_url || '') !== (settings.widget_public_base_url || '') ||
      (draft.widget_api_base_url || '') !== (settings.widget_api_base_url || '') ||
      (draft.embed_header_comment || '') !== (settings.embed_header_comment || '') ||
      (draft.embed_footer_comment || '') !== (settings.embed_footer_comment || '')
    );
  }, [draft, settings]);
  useUnsavedChanges(isDirty);

  // Addresses typed here that no snippet could use; one stored earlier may stay.
  const problems = changedFieldProblems(draft, settings as unknown as Record<string, unknown>);

  const handleSave = () => {
    onSave({
      widget_loader_base_url: draft.widget_loader_base_url.trim() || null,
      widget_asset_base_url: draft.widget_asset_base_url.trim() || null,
      widget_public_base_url: draft.widget_public_base_url.trim() || null,
      widget_api_base_url: draft.widget_api_base_url.trim() || null,
      embed_header_comment: draft.embed_header_comment.trim() || null,
      embed_footer_comment: draft.embed_footer_comment.trim() || null,
    });
  };

  const handleReset = () => {
    setDraft({
      widget_loader_base_url: settings.widget_loader_base_url || '',
      widget_asset_base_url: settings.widget_asset_base_url || '',
      widget_public_base_url: settings.widget_public_base_url || '',
      widget_api_base_url: settings.widget_api_base_url || '',
      embed_header_comment: settings.embed_header_comment || '',
      embed_footer_comment: settings.embed_footer_comment || '',
    });
  };

  const runTest = async (kind: WidgetUrlTestKind, url: string) => {
    setTests((s) => ({ ...s, [kind]: { loading: true, result: null } }));
    try {
      const result = await testWidgetUrl({
        kind,
        url,
        asset_base: urls.assetBase,
        api_base: urls.apiBase,
      });
      setTests((s) => ({ ...s, [kind]: { loading: false, result } }));
    } catch (err) {
      setTests((s) => ({
        ...s,
        [kind]: {
          loading: false,
          result: {
            kind,
            url,
            status: 'failed',
            http_status: null,
            content_type: null,
            response_kind: null,
            duration_ms: null,
            message: (err as Error | undefined)?.message || t('admin.widgetSettingsPage.urls.requestFailed' as TranslationKey),
          },
        },
      }));
    }
  };

  const runAllTests = async () => {
    await Promise.all([
      runTest('loader', urls.loaderUrl),
      runTest('manifest', urls.manifestUrl),
      runTest('runtime', `${urls.runtimeBase}runtime.js`),
      runTest('stylesheet', urls.stylesheetUrl),
      runTest('api_bootstrap', urls.bootstrapUrl),
    ]);
  };

  const copyEmbed = async () => {
    try {
      await navigator.clipboard.writeText(embedSnippet);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
      toast({ title: t('admin.widgetSettingsPage.urls.copied' as TranslationKey), description: t('admin.widgetSettingsPage.urls.copiedDescription' as TranslationKey, { label: t('admin.widgetSettingsPage.urls.embedTitle' as TranslationKey) }) });
    } catch {
      toast({ title: t('admin.widgetSettingsPage.urls.copyFailed' as TranslationKey), variant: 'destructive' });
    }
  };

  return (
    <div className="space-y-6">
      {/* ─── Base URL editors ──────────────────────────────────────── */}
      <AdminPanel icon={Globe} title={t('admin.widgetSettingsPage.urls.title' as TranslationKey)} description={t('admin.widgetSettingsPage.urls.description' as TranslationKey)}>
        <div className="space-y-4">
          {URL_FIELDS.map((field) => (
            <div key={field.key} className="space-y-2 rounded-lg border border-border p-4">
              <div className="flex items-center gap-2">
                <field.icon className="h-4 w-4 text-primary" />
                <Label htmlFor={field.key} className="text-sm font-medium">{t(`admin.widgetSettingsPage.urls.fields.${field.key}.label` as TranslationKey)}</Label>
              </div>
              <p className="text-xs text-muted-foreground">{t(`admin.widgetSettingsPage.urls.fields.${field.key}.description` as TranslationKey)}</p>
              <Input
                id={field.key}
                aria-invalid={problems.some((p) => p.field === field.key)}
                value={(draft[field.key as keyof typeof draft] as string) || ''}
                onChange={(e) => setDraft((d) => ({ ...d, [field.key]: e.target.value }))}
                placeholder={field.placeholder}
                className="font-mono text-xs"
              />
              {problems.filter((p) => p.field === field.key).map((p) => (
                <p key={p.field} role="alert" className="text-xs text-destructive">{fieldProblemText(t, p)}</p>
              ))}
            </div>
          ))}

          <div className="flex items-center justify-end gap-2 pt-2">
            <Button variant="ghost" size="sm" onClick={handleReset} disabled={!isDirty || saving}>
              {t('admin.widgetSettingsPage.urls.reset' as TranslationKey)}
            </Button>
            <Button size="sm" onClick={handleSave} disabled={!isDirty || saving || problems.length > 0}>
              {saving ? <Loader2 className="h-4 w-4 animate-spin me-1.5" /> : null}
              {t('admin.widgetSettingsPage.urls.save' as TranslationKey)}
            </Button>
          </div>

          {urls.hasMissing ? (
            <div className="flex items-start gap-2 bg-muted text-muted-foreground rounded-lg p-3 text-xs border border-border">
              <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" />
              <p>
                {t('admin.widgetSettingsPage.urls.missing' as TranslationKey)}
              </p>
            </div>
          ) : null}

          {urls.mismatches.length > 0 ? (
            <div className="space-y-2">
              {urls.mismatches.map((m, i) => (
                <div
                  key={i}
                  className="flex items-start gap-2 bg-destructive/10 text-destructive rounded-lg p-3 text-xs"
                >
                  <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" />
                  <div>
                    <p className="font-medium">{t(`admin.widgetSettingsPage.urls.mismatch.${m.kind}.title`)}</p>
                    <p className="opacity-80 mt-0.5">{t(`admin.widgetSettingsPage.urls.mismatch.${m.kind}.detail`, { first: m.first, second: m.second })}</p>
                  </div>
                </div>
              ))}
            </div>
          ) : null}
        </div>
      </AdminPanel>

      {/* ─── Computed URL previews + tests ─────────────────────────── */}
      <AdminPanel
        icon={PlayCircle}
        tone="sky"
        title={t('admin.widgetSettingsPage.urls.diagnosticsTitle' as TranslationKey)}
        description={t('admin.widgetSettingsPage.urls.diagnosticsDescription' as TranslationKey)}
        action={(
          <Button variant="outline" size="sm" onClick={runAllTests} className="gap-1.5">
            <PlayCircle className="h-4 w-4" />
            {t('admin.widgetSettingsPage.urls.runAll' as TranslationKey)}
          </Button>
        )}
      >
        <div className="space-y-3">
          <UrlRow
            label={t('admin.widgetSettingsPage.urls.rows.loader' as TranslationKey)}
            url={urls.loaderUrl}
            test={tests.loader}
            onTest={() => runTest('loader', urls.loaderUrl)}
          />
          <UrlRow
            label={t('admin.widgetSettingsPage.urls.rows.manifest' as TranslationKey)}
            url={urls.manifestUrl}
            test={tests.manifest}
            onTest={() => runTest('manifest', urls.manifestUrl)}
          />
          <UrlRow
            label={t('admin.widgetSettingsPage.urls.rows.runtime' as TranslationKey)}
            url={`${urls.runtimeBase}runtime.js`}
            test={tests.runtime}
            onTest={() => runTest('runtime', `${urls.runtimeBase}runtime.js`)}
          />
          <UrlRow
            label={t('admin.widgetSettingsPage.urls.rows.stylesheet' as TranslationKey)}
            url={urls.stylesheetUrl}
            test={tests.stylesheet}
            onTest={() => runTest('stylesheet', urls.stylesheetUrl)}
          />
          <UrlRow
            label={t('admin.widgetSettingsPage.urls.rows.bootstrap' as TranslationKey)}
            url={urls.bootstrapUrl}
            test={tests.api_bootstrap}
            onTest={() => runTest('api_bootstrap', urls.bootstrapUrl)}
          />
        </div>
      </AdminPanel>

      {/* ─── Embed snippet ─────────────────────────────────────────── */}
      <AdminPanel
        icon={Code2}
        tone="violet"
        title={t('admin.widgetSettingsPage.urls.embedTitle' as TranslationKey)}
        description={t('admin.widgetSettingsPage.urls.embedDescription' as TranslationKey)}
        action={(
          <Button variant="outline" size="sm" onClick={copyEmbed} className="gap-1.5">
            {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
            {copied ? t('admin.widgetSettingsPage.urls.copied' as TranslationKey) : t('admin.widgetSettingsPage.urls.copy' as TranslationKey)}
          </Button>
        )}
      >
        <div className="space-y-3">



          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label className="text-xs text-muted-foreground">{t('admin.widgetSettingsPage.urls.headerComment' as TranslationKey)}</Label>
              <Textarea
                value={draft.embed_header_comment}
                onChange={(e) => setDraft((d) => ({ ...d, embed_header_comment: e.target.value }))}
                placeholder={t('admin.widgetSettingsPage.urls.headerPlaceholder' as TranslationKey)}
                rows={3}
                className="font-mono text-xs"
              />
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs text-muted-foreground">{t('admin.widgetSettingsPage.urls.footerComment' as TranslationKey)}</Label>
              <Textarea
                value={draft.embed_footer_comment}
                onChange={(e) => setDraft((d) => ({ ...d, embed_footer_comment: e.target.value }))}
                placeholder={t('admin.widgetSettingsPage.urls.footerPlaceholder' as TranslationKey)}
                rows={3}
                className="font-mono text-xs"
              />
            </div>
          </div>
          <p className="text-[11px] text-muted-foreground">
            {t('admin.widgetSettingsPage.urls.commentsHint' as TranslationKey)}
          </p>

          <div className="flex items-center justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={handleReset} disabled={!isDirty || saving}>
              {t('admin.widgetSettingsPage.urls.reset' as TranslationKey)}
            </Button>
            <Button size="sm" onClick={handleSave} disabled={!isDirty || saving || problems.length > 0}>
              {saving ? <Loader2 className="h-4 w-4 animate-spin me-1.5" /> : null}
              {t('admin.widgetSettingsPage.urls.save' as TranslationKey)}
            </Button>
          </div>



          <Textarea
            readOnly
            value={embedSnippet}
            rows={10}
            className="font-mono text-xs bg-muted/40"
          />
        </div>
      </AdminPanel>
    </div>
  );
}

/* ─── Single URL row with status + test button ────────────────────── */
function UrlRow({
  label,
  url,
  test,
  onTest,
}: {
  label: string;
  url: string;
  test: TestState;
  onTest: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="rounded-lg border border-border p-3 space-y-2">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-xs font-medium text-muted-foreground">{label}</p>
          <p className="text-xs font-mono truncate text-foreground/90 mt-0.5">{url}</p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <StatusBadge status={test.result?.status} />
          <Button variant="outline" size="sm" onClick={onTest} disabled={test.loading} className="h-8 gap-1.5">
            {test.loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
            {t('admin.widgetSettingsPage.urls.test' as TranslationKey)}
          </Button>
        </div>
      </div>
      {test.result ? (
        <div className="text-xs text-muted-foreground bg-muted/30 rounded p-2 space-y-1">
          <p className="text-foreground/90">{test.result.message}</p>
          <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] opacity-80">
            {test.result.http_status != null ? <span>HTTP {test.result.http_status}</span> : null}
            {test.result.content_type ? <span>{test.result.content_type}</span> : null}
            {test.result.duration_ms != null ? <span>{t('admin.widgetSettingsPage.urls.ms' as TranslationKey, { value: test.result.duration_ms })}</span> : null}
            {test.result.response_kind ? <span>{t('admin.widgetSettingsPage.urls.kind' as TranslationKey, { kind: test.result.response_kind })}</span> : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
