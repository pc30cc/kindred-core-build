/**
 * The token profile of a conversation (docs/operations/AI_MODELS.md,
 * "Prices follow the model"): the profile every customer figure uses now
 * (the assumed 5,500 / 900 until a measured one is in use), the saved
 * measurement if any, a "Measure" button that reads 30 days of agent_turn
 * usage and shows the result with its sample (conversations, workspaces),
 * "Save this profile" (only when the sample meets the minimum: 300
 * conversations from 10 workspaces, none over a quarter; the server
 * measures the same window again and saves only the figures shown), and
 * the "Use the measured profile for prices" switch (off by default; it needs
 * a saved measurement that meets the minimum), which moves every customer
 * figure (the website, the billing page, the workspace model card) from the
 * assumed profile to the measured one. The line under it says what the
 * website counts one conversation at now, in the edition's currency (Toman
 * in Iran; USD or TRY elsewhere, never Rial).
 */
import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Gauge, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { toast } from '@/hooks/use-toast';
import { useI18n } from '@/i18n';
import {
  AiModelsApiError,
  aiModelsApi,
  type AiModelsOverview,
  type AiProfileMeasurement,
  type AiProfileProblem,
} from '@/lib/aiModelsApi';
import { formatCount, formatCustomer } from './format';
import { errorText, useRefreshOverview } from './logic';
import { TLatin } from './shared';

/** The server's minimum when an older overview does not carry it. */
const FALLBACK_MINIMUM = { conversations: 300, workspaces: 10, maxWorkspaceShare: 0.25 };

export function ProfileCard({ overview }: { overview: AiModelsOverview }) {
  const { t, locale } = useI18n();
  const refresh = useRefreshOverview();
  const [result, setResult] = useState<{ measurement: AiProfileMeasurement; problem: AiProfileProblem | null } | null>(null);
  const profile = overview.profile;
  const saved = profile.saved ?? null;
  const minimum = profile.minimum ?? FALLBACK_MINIMUM;
  const n = (v: number | null | undefined) => formatCount(v ?? null, locale);
  const minimumValues = {
    conversations: n(minimum.conversations),
    workspaces: n(minimum.workspaces),
    share: n(Math.round(minimum.maxWorkspaceShare * 100)),
  };

  const measure = useMutation({
    mutationFn: () => aiModelsApi.measureProfile(),
    onSuccess: (r) => setResult({ measurement: r.measurement, problem: r.problem ?? null }),
    onError: (e) => toast({ title: errorText(t, e), variant: 'destructive' }),
  });
  const save = useMutation({
    mutationFn: (m: AiProfileMeasurement) => aiModelsApi.measureProfile({
      to: m.to,
      expect: { input_tokens: m.input_tokens, output_tokens: m.output_tokens, sample_size: m.sample_size },
    }),
    onSuccess: async (r) => {
      setResult({ measurement: r.measurement, problem: r.problem ?? null });
      toast({ title: t('adminAiModels.profile.saved') });
      await refresh();
    },
    onError: (e) => {
      // The window read differently on the second look (or the sample fell
      // short): show what the server measured, so the next save is of that.
      const body = e instanceof AiModelsApiError ? e.body : undefined;
      const fresh = body?.measurement as AiProfileMeasurement | undefined;
      if (fresh && typeof fresh === 'object') {
        setResult({ measurement: fresh, problem: (body?.problem as AiProfileProblem | null | undefined) ?? null });
      }
      toast({ title: errorText(t, e), variant: 'destructive' });
    },
  });
  const toggle = useMutation({
    mutationFn: (enabled: boolean) => aiModelsApi.setPublicPrices(enabled),
    onSuccess: () => refresh(),
    onError: (e) => toast({ title: errorText(t, e), variant: 'destructive' }),
  });

  const basis = overview.publicBasis;
  const savedDate = saved?.measuredAt ? new Date(saved.measuredAt).toLocaleDateString(locale) : '';
  const m = result?.measurement ?? null;
  const problem = result?.problem ?? null;
  const canSave = !!m && problem === null && m.sample_size > 0;
  const switchOn = profile.usedForPublicPrices === true;

  return (
    <Card data-testid="ai-profile-card">
      <CardContent className="space-y-3 p-4">
        <div className="space-y-1">
          <h3 className="flex items-center gap-1.5 text-sm font-medium"><Gauge className="h-4 w-4" aria-hidden />{t('adminAiModels.profile.title')}</h3>
          <p className="text-[11px] text-muted-foreground">{t('adminAiModels.profile.description')}</p>
        </div>
        <p className="text-xs" data-testid="ai-profile-in-use">
          {t(profile.measured ? 'adminAiModels.profile.inUseMeasured' : 'adminAiModels.profile.inUseAssumed', {
            input: n(profile.input_tokens), output: n(profile.output_tokens),
          })}
        </p>
        <p className="text-xs text-muted-foreground" data-testid="ai-profile-stored">
          {saved
            ? t('adminAiModels.profile.measuredLine', {
              input: n(saved.input_tokens), output: n(saved.output_tokens),
              sample: n(saved.sampleSize), workspaces: n(saved.workspaces), days: n(saved.windowDays), date: savedDate,
            })
            : t('adminAiModels.profile.notMeasured')}
          {saved && !saved.qualifies && <>{' '}{t('adminAiModels.profile.savedBelowMinimum')}</>}
        </p>

        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" onClick={() => measure.mutate()} disabled={measure.isPending || save.isPending} data-testid="ai-profile-measure">
            {measure.isPending && <Loader2 className="me-1 h-3.5 w-3.5 animate-spin" />}
            {measure.isPending ? t('adminAiModels.profile.measuring') : t('adminAiModels.profile.measure')}
          </Button>
          {canSave && m && (
            <Button size="sm" onClick={() => save.mutate(m)} disabled={save.isPending || measure.isPending} data-testid="ai-profile-save">
              {save.isPending && <Loader2 className="me-1 h-3.5 w-3.5 animate-spin" />}
              {t('adminAiModels.profile.save')}
            </Button>
          )}
        </div>
        {m && (
          <div className="space-y-1 rounded-md bg-muted/40 p-2 text-xs" role="status" data-testid="ai-profile-result">
            {m.sample_size > 0 ? (
              <>
                <p>{t('adminAiModels.profile.resultLine', {
                  input: n(m.input_tokens), cached: n(m.cached_input_tokens), output: n(m.output_tokens),
                  sample: n(m.sample_size), turns: n(m.turns), workspaces: n(m.workspaces ?? 0),
                })}</p>
                {problem && (
                  <p className="text-amber-500" data-testid="ai-profile-below-minimum">
                    {`${t(`adminAiModels.errors.${problem}`)} ${t('adminAiModels.profile.belowMinimum', minimumValues)}`}
                  </p>
                )}
                {m.truncated && <p className="text-muted-foreground">{t('adminAiModels.profile.truncated')}</p>}
              </>
            ) : (
              <p>{t('adminAiModels.profile.noSample')}</p>
            )}
          </div>
        )}

        <div className="flex items-start gap-2 border-t border-border/60 pt-3">
          <Switch
            id="ai-public-prices"
            checked={switchOn}
            disabled={toggle.isPending || (!switchOn && !saved?.qualifies)}
            onCheckedChange={(v) => toggle.mutate(v)}
            data-testid="ai-public-prices"
          />
          <div className="space-y-0.5">
            <Label htmlFor="ai-public-prices" className="text-sm">{t('adminAiModels.profile.publicSwitch')}</Label>
            <p className="text-[11px] text-muted-foreground">{t('adminAiModels.profile.publicSwitchHint', minimumValues)}</p>
            <p className="text-xs" data-testid="ai-public-basis">
              {/* From what the server counts with: the fixed amount says so whatever the switch. */}
              {t(!basis?.followsModel
                ? 'adminAiModels.profile.publicFallback'
                : profile.measured
                  ? 'adminAiModels.profile.publicOn'
                  : 'adminAiModels.profile.publicOff')}
              {basis && (
                <>
                  {' '}
                  {/* The model id stays Latin (never Persian digits). */}
                  <TLatin
                    text={(v) => t('adminAiModels.profile.publicNow', {
                      amount: formatCustomer(basis.customer, overview, locale),
                      model: basis.followsModel && basis.model ? t('adminAiModels.profile.publicModel', { model: v.model }) : '',
                    })}
                    values={{ model: basis.model?.model ?? '' }}
                  />
                </>
              )}
            </p>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
