/**
 * The token profile of a conversation (PR 4; docs/operations/AI_MODELS.md,
 * "Prices follow the model"): what is stored, a "Measure" button that reads
 * 30 days of agent_turn usage and shows the result with its sample size,
 * "Save this profile" (the server measures again and saves, audited), and
 * the "Use the measured profile for public prices" switch (off by default,
 * owner decision 11; it needs a saved profile), which governs the website's
 * pricing pages only: the billing page and the model card use the saved
 * profile (else the 4,000 / 500 assumption) whatever the switch. The line
 * under it says what the website counts one conversation at now, in the
 * edition's currency (Toman in Iran; USD or TRY elsewhere, never Rial).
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
import { aiModelsApi, type AiModelsOverview, type AiProfileMeasurement } from '@/lib/aiModelsApi';
import { formatCount, formatCustomer } from './format';
import { errorText, useRefreshOverview } from './logic';
import { TLatin } from './shared';

/** Below this many conversations the card asks for a second look before saving. */
const SMALL_SAMPLE = 30;

export function ProfileCard({ overview }: { overview: AiModelsOverview }) {
  const { t, locale } = useI18n();
  const refresh = useRefreshOverview();
  const [result, setResult] = useState<AiProfileMeasurement | null>(null);
  const profile = overview.profile;
  const n = (v: number | null | undefined) => formatCount(v ?? null, locale);

  const measure = useMutation({
    mutationFn: () => aiModelsApi.measureProfile(false),
    onSuccess: (r) => setResult(r.measurement),
    onError: (e) => toast({ title: errorText(t, e), variant: 'destructive' }),
  });
  const save = useMutation({
    mutationFn: () => aiModelsApi.measureProfile(true),
    onSuccess: async (r) => {
      setResult(r.measurement);
      toast({ title: t('adminAiModels.profile.saved') });
      await refresh();
    },
    onError: (e) => toast({ title: errorText(t, e), variant: 'destructive' }),
  });
  const toggle = useMutation({
    mutationFn: (enabled: boolean) => aiModelsApi.setPublicPrices(enabled),
    onSuccess: () => refresh(),
    onError: (e) => toast({ title: errorText(t, e), variant: 'destructive' }),
  });

  const basis = overview.publicBasis;
  const date = profile.measuredAt ? new Date(profile.measuredAt).toLocaleDateString(locale) : '';

  return (
    <Card data-testid="ai-profile-card">
      <CardContent className="space-y-3 p-4">
        <div className="space-y-1">
          <h3 className="flex items-center gap-1.5 text-sm font-medium"><Gauge className="h-4 w-4" aria-hidden />{t('adminAiModels.profile.title')}</h3>
          <p className="text-[11px] text-muted-foreground">{t('adminAiModels.profile.description')}</p>
        </div>
        <p className="text-xs" data-testid="ai-profile-stored">
          {profile.measured
            ? t('adminAiModels.profile.measuredLine', {
              input: n(profile.input_tokens), output: n(profile.output_tokens),
              sample: n(profile.sampleSize), days: n(profile.windowDays), date,
            })
            : t('adminAiModels.profile.assumed', { input: n(profile.input_tokens), output: n(profile.output_tokens) })}
        </p>

        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" onClick={() => measure.mutate()} disabled={measure.isPending || save.isPending} data-testid="ai-profile-measure">
            {measure.isPending && <Loader2 className="me-1 h-3.5 w-3.5 animate-spin" />}
            {measure.isPending ? t('adminAiModels.profile.measuring') : t('adminAiModels.profile.measure')}
          </Button>
          {result && result.sample_size > 0 && (
            <Button size="sm" onClick={() => save.mutate()} disabled={save.isPending} data-testid="ai-profile-save">
              {save.isPending && <Loader2 className="me-1 h-3.5 w-3.5 animate-spin" />}
              {t('adminAiModels.profile.save')}
            </Button>
          )}
        </div>
        {result && (
          <div className="space-y-1 rounded-md bg-muted/40 p-2 text-xs" role="status" data-testid="ai-profile-result">
            {result.sample_size > 0 ? (
              <>
                <p>{t('adminAiModels.profile.resultLine', {
                  input: n(result.input_tokens), cached: n(result.cached_input_tokens), output: n(result.output_tokens),
                  sample: n(result.sample_size), turns: n(result.turns),
                })}</p>
                {result.sample_size < SMALL_SAMPLE && <p className="text-amber-500">{t('adminAiModels.profile.smallSample')}</p>}
                {result.truncated && <p className="text-muted-foreground">{t('adminAiModels.profile.truncated')}</p>}
              </>
            ) : (
              <p>{t('adminAiModels.profile.noSample')}</p>
            )}
          </div>
        )}

        <div className="flex items-start gap-2 border-t border-border/60 pt-3">
          <Switch
            id="ai-public-prices"
            checked={profile.usedForPublicPrices === true}
            disabled={toggle.isPending || (!profile.measured && profile.usedForPublicPrices !== true)}
            onCheckedChange={(v) => toggle.mutate(v)}
            data-testid="ai-public-prices"
          />
          <div className="space-y-0.5">
            <Label htmlFor="ai-public-prices" className="text-sm">{t('adminAiModels.profile.publicSwitch')}</Label>
            <p className="text-[11px] text-muted-foreground">{t('adminAiModels.profile.publicSwitchHint')}</p>
            <p className="text-xs" data-testid="ai-public-basis">
              {/* From what the server counts with, not the switch alone: on but on the fixed amount says so. */}
              {t(!profile.usedForPublicPrices
                ? 'adminAiModels.profile.publicOff'
                : basis?.followsModel
                  ? 'adminAiModels.profile.publicOn'
                  : 'adminAiModels.profile.publicOnFallback')}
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
