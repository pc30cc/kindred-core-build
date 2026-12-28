/**
 * Translating a conversation is a plan feature (docs/visitor-widget/P2B.md):
 * `ai_message_translation`, off by default so off on every plan without a
 * migration, named in the plan editor, on the plan card and in the AI
 * credit's list of uses in every language.
 */
import { describe, expect, it, vi } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { render, screen } from '@testing-library/react';
import en from '@/i18n/locales/en';
import fa from '@/i18n/locales/fa';
import tr from '@/i18n/locales/tr';
import { getCapability } from '../../../server/services/billing/capabilityRegistry';
import { resolveEffectiveEntitlements } from '../../../server/services/billing/effectiveEntitlements';
import { AI_MESSAGE_TRANSLATION_KEY, MESSAGE_TRANSLATION_ENTRY_POINT } from '../../../shared/messageTranslation';

vi.mock('@/i18n', () => ({ useTranslation: () => ({ locale: 'en', dir: 'ltr', t: (k: string) => k }) }));
vi.mock('@/hooks/useEdition', () => ({ useEdition: () => ({ features: { bale: true } }) }));

const PlanFeatures = (await import('@/pages/app/billing/account/PlanFeatures')).default;

describe('ai_message_translation', () => {
  it('is a plan-only AI feature, off unless a plan turns it on', () => {
    expect(getCapability(AI_MESSAGE_TRANSLATION_KEY)).toMatchObject({
      type: 'feature', group: 'visitor_widget', defaultValue: false, planConfigurable: true, workspaceOverridable: false, userVisible: true,
    });
    const effective = (entitlements: Record<string, boolean>) =>
      resolveEffectiveEntitlements({ entitlements, planLimits: {}, limitOverrides: null } as never, [], []).features[AI_MESSAGE_TRANSLATION_KEY];
    expect(effective({ ai_assistant: true })).toEqual({ value: false, source: 'default' });
    expect(effective({ [AI_MESSAGE_TRANSLATION_KEY]: true })).toEqual({ value: true, source: 'plan' });
  });

  it('no migration statement turns it on', () => {
    for (const file of readdirSync('database/migrations')) {
      const sql = readFileSync(`database/migrations/${file}`, 'utf8').split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
      expect(sql, file).not.toMatch(/\bai_message_translation\b/);
    }
  });

  it('is on the card of a plan that has it, and only there', () => {
    const lines = () => screen.queryAllByRole('listitem').map((li) => li.textContent);
    const { unmount } = render(<PlanFeatures limits={{}} entitlements={{ [AI_MESSAGE_TRANSLATION_KEY]: true, ai_assistant: true }} />);
    expect(lines()).toContain('billing.plans.feat.ai_message_translation');
    unmount();
    render(<PlanFeatures limits={{}} entitlements={{ ai_operator_assist: true }} />);
    expect(lines()).not.toContain('billing.plans.feat.ai_message_translation');
    expect(new Set([en, fa, tr].map((l) => (l as typeof en).billing.plans.feat.ai_message_translation)).size).toBe(3);
  });

  it('has a name of its own where the AI credit\'s uses are listed, in every language', () => {
    const names = [en, fa, tr].map((l) => (l as typeof en).aiBilling.entryPoints[MESSAGE_TRANSLATION_ENTRY_POINT]);
    expect(names.every(Boolean)).toBe(true);
    expect(new Set(names).size).toBe(3);
  });
});
