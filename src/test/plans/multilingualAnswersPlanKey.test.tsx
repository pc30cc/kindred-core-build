/**
 * Answers in every visitor language are a plan feature
 * (docs/visitor-widget/P2E.md): `ai_multilingual_answers`, off by default so
 * off on every plan without a migration, named in the plan editor and on the
 * plan card in every language.
 */
import { describe, expect, it, vi } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { render, screen } from '@testing-library/react';
import en from '@/i18n/locales/en';
import fa from '@/i18n/locales/fa';
import tr from '@/i18n/locales/tr';
import { getCapability } from '../../../server/services/billing/capabilityRegistry';
import { resolveEffectiveEntitlements } from '../../../server/services/billing/effectiveEntitlements';
import { WIDGET_CAPABILITY_KEYS } from '../../../server/services/widget/entitlements';
import { AI_MULTILINGUAL_ANSWERS_KEY as KEY } from '../../../shared/aiAnswerLanguages';

vi.mock('@/i18n', () => ({ useTranslation: () => ({ locale: 'en', dir: 'ltr', t: (k: string) => k }) }));
vi.mock('@/hooks/useEdition', () => ({ useEdition: () => ({ features: { bale: true } }) }));

const PlanFeatures = (await import('@/pages/app/billing/account/PlanFeatures')).default;

describe('ai_multilingual_answers', () => {
  it('is a plan-only AI feature, off unless a plan turns it on, and no part of the widget\'s config', () => {
    expect(getCapability(KEY)).toMatchObject({
      type: 'feature', group: 'visitor_widget', defaultValue: false, planConfigurable: true, workspaceOverridable: false, userVisible: true,
    });
    const effective = (entitlements: Record<string, boolean>) =>
      resolveEffectiveEntitlements({ entitlements, planLimits: {}, limitOverrides: null } as never, [], []).features[KEY];
    expect(effective({ ai_assistant: true, ai_message_translation: true, content_translation: true })).toEqual({ value: false, source: 'default' });
    expect(effective({ [KEY]: true })).toEqual({ value: true, source: 'plan' });
    expect(WIDGET_CAPABILITY_KEYS).not.toContain(KEY);
  });

  it('no migration turns it on', () => {
    for (const file of readdirSync('database/migrations')) {
      // As a key; 461e's comments only name it.
      expect(readFileSync(`database/migrations/${file}`, 'utf8'), file).not.toMatch(/["']ai_multilingual_answers["']/);
    }
  });

  it('is on the card of a plan that has it, and only there', () => {
    const lines = () => screen.queryAllByRole('listitem').map((li) => li.textContent);
    const { unmount } = render(<PlanFeatures limits={{}} entitlements={{ [KEY]: true, ai_assistant: true }} />);
    expect(lines()).toContain(`billing.plans.feat.${KEY}`);
    unmount();
    render(<PlanFeatures limits={{}} entitlements={{ ai_message_translation: true }} />);
    expect(lines()).not.toContain(`billing.plans.feat.${KEY}`);
    expect(new Set([en, fa, tr].map((l) => (l as typeof en).billing.plans.feat[KEY])).size).toBe(3);
  });
});
