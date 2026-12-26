/**
 * The workspace's own texts in several languages are a plan feature
 * (docs/visitor-widget/P2D.md): `content_translation`, off by default so off
 * on every plan without a migration, named in the plan editor, on the plan
 * card and in the AI credit's list of uses in every language.
 */
import { describe, expect, it, vi } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { render, screen } from '@testing-library/react';
import en from '@/i18n/locales/en';
import fa from '@/i18n/locales/fa';
import tr from '@/i18n/locales/tr';
import { getCapability } from '../../../server/services/billing/capabilityRegistry';
import { resolveEffectiveEntitlements } from '../../../server/services/billing/effectiveEntitlements';
import { WIDGET_CAPABILITY_KEYS, WIDGET_CUSTOMIZATION_CAPABILITY } from '../../../server/services/widget/entitlements';
import { CONTENT_TRANSLATION_ENTRY_POINT, CONTENT_TRANSLATION_KEY as KEY } from '../../../shared/contentTranslation';

vi.mock('@/i18n', () => ({ useTranslation: () => ({ locale: 'en', dir: 'ltr', t: (k: string) => k }) }));
vi.mock('@/hooks/useEdition', () => ({ useEdition: () => ({ features: { bale: true } }) }));

const PlanFeatures = (await import('@/pages/app/billing/account/PlanFeatures')).default;

describe('content_translation', () => {
  it('is a plan-only widget feature, off unless a plan turns it on', () => {
    expect(getCapability(KEY)).toMatchObject({
      type: 'feature', group: 'visitor_widget', defaultValue: false, planConfigurable: true, workspaceOverridable: false, userVisible: true,
    });
    const effective = (entitlements: Record<string, boolean>) =>
      resolveEffectiveEntitlements({ entitlements, planLimits: {}, limitOverrides: null } as never, [], []).features[KEY];
    expect(effective({ ai_assistant: true })).toEqual({ value: false, source: 'default' });
    expect(effective({ [KEY]: true })).toEqual({ value: true, source: 'plan' });
  });

  it('a plan without it hides the translations and clears no setting', () => {
    expect(WIDGET_CAPABILITY_KEYS).toContain(KEY);
    expect(Object.values(WIDGET_CUSTOMIZATION_CAPABILITY).map((c) => c.capability)).not.toContain(KEY);
  });

  it('no migration turns it on', () => {
    for (const file of readdirSync('database/migrations')) {
      const sql = readFileSync(`database/migrations/${file}`, 'utf8');
      // As a key ("content_translation":true); 449d's functions only begin with the word.
      expect(sql, file).not.toMatch(/["']content_translation["']/);
    }
  });

  it('is on the card of a plan that has it, and only there', () => {
    const lines = () => screen.queryAllByRole('listitem').map((li) => li.textContent);
    const { unmount } = render(<PlanFeatures limits={{}} entitlements={{ [KEY]: true }} />);
    expect(lines()).toContain(`billing.plans.feat.${KEY}`);
    unmount();
    render(<PlanFeatures limits={{}} entitlements={{ ai_message_translation: true }} />);
    expect(lines()).not.toContain(`billing.plans.feat.${KEY}`);
    expect(new Set([en, fa, tr].map((l) => (l as typeof en).billing.plans.feat[KEY])).size).toBe(3);
  });

  it('has a name of its own where the AI credit\'s uses are listed, in every language', () => {
    const names = [en, fa, tr].map((l) => (l as typeof en).aiBilling.entryPoints[CONTENT_TRANSLATION_ENTRY_POINT]);
    expect(names.every(Boolean)).toBe(true);
    expect(new Set(names).size).toBe(3);
  });
});
