/**
 * The workspace's own widget forms are a plan feature (docs/visitor-widget/P3A.md):
 * `advanced_forms`, off by default so off on every plan without a migration,
 * named in the plan editor and on the plan card in every language.
 */
import { describe, expect, it, vi } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { render, screen } from '@testing-library/react';
import en from '@/i18n/locales/en';
import fa from '@/i18n/locales/fa';
import tr from '@/i18n/locales/tr';
import { capabilityLabel } from '@/lib/capability-i18n';
import { getCapability } from '../../../server/services/billing/capabilityRegistry';
import { resolveEffectiveEntitlements } from '../../../server/services/billing/effectiveEntitlements';
import { WIDGET_CAPABILITY_KEYS } from '../../../server/services/widget/entitlements';
import { ADVANCED_FORMS_KEY as KEY } from '../../../shared/widgetForms';

vi.mock('@/i18n', () => ({ useTranslation: () => ({ locale: 'en', dir: 'ltr', t: (k: string) => k }) }));
vi.mock('@/hooks/useEdition', () => ({ useEdition: () => ({ features: { bale: true } }) }));

const PlanFeatures = (await import('@/pages/app/billing/account/PlanFeatures')).default;

describe('advanced_forms', () => {
  it('is a widget feature, off unless a plan turns it on', () => {
    expect(getCapability(KEY)).toMatchObject({ type: 'feature', group: 'visitor_widget', defaultValue: false, planConfigurable: true, userVisible: true });
    const effective = (entitlements: Record<string, boolean>) =>
      resolveEffectiveEntitlements({ entitlements, planLimits: {}, limitOverrides: null } as never, [], []).features[KEY];
    expect(effective({ widget_prechat_form: true })).toEqual({ value: false, source: 'default' });
    expect(effective({ [KEY]: true })).toEqual({ value: true, source: 'plan' });
    expect(WIDGET_CAPABILITY_KEYS).toContain(KEY);
  });

  it('no migration turns it on', () => {
    for (const file of readdirSync('database/migrations')) {
      expect(readFileSync(`database/migrations/${file}`, 'utf8'), file).not.toMatch(/["']advanced_forms["']/);
    }
  });

  it('is on the card of a plan that has it, and only there, with a name in every language', () => {
    const lines = () => screen.queryAllByRole('listitem').map((li) => li.textContent);
    const { unmount } = render(<PlanFeatures limits={{}} entitlements={{ [KEY]: true }} />);
    expect(lines()).toContain(`billing.plans.feat.${KEY}`);
    unmount();
    render(<PlanFeatures limits={{}} entitlements={{ content_translation: true }} />);
    expect(lines()).not.toContain(`billing.plans.feat.${KEY}`);
    expect(new Set([en, fa, tr].map((l) => (l as typeof en).billing.plans.feat[KEY])).size).toBe(3);
    expect(new Set((['en', 'fa', 'tr'] as const).map((l) => capabilityLabel(KEY, l, KEY))).size).toBe(3);
  });
});
