/**
 * Choosing the AI model is a plan feature (owner, 2026-12-16;
 * docs/operations/AI_MODELS.md, "Workspace model choice"): the registry key
 * `ai_model_choice`, off by default so off on every plan without a
 * migration, named in the plan editor and on the customer's plan card in
 * every language, with one rule (shared/aiModelChoice.ts) for the panel and
 * the server.
 */
import { describe, expect, it, vi } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { render, screen } from '@testing-library/react';
import en from '@/i18n/locales/en';
import fa from '@/i18n/locales/fa';
import tr from '@/i18n/locales/tr';
import { capabilityDescription, capabilityLabel } from '@/lib/capability-i18n';
import { getCapability } from '../../../server/services/billing/capabilityRegistry';
import { resolveEffectiveEntitlements } from '../../../server/services/billing/effectiveEntitlements';
import {
  AI_MODEL_CHOICE_KEY,
  aiModelChoiceAccess,
  aiModelChoicePlanAllows,
  isModelOfferedToWorkspaces,
} from '../../../shared/aiModelChoice';

vi.mock('@/i18n', () => ({
  useTranslation: () => ({ locale: 'en', dir: 'ltr', t: (k: string) => k }),
}));
vi.mock('@/hooks/useEdition', () => ({ useEdition: () => ({ features: { bale: true } }) }));

const PlanFeatures = (await import('@/pages/app/billing/account/PlanFeatures')).default;

type Locale = typeof en;
const locales: Array<[string, Locale]> = [['en', en], ['fa', fa as unknown as Locale], ['tr', tr as unknown as Locale]];

describe('ai_model_choice', () => {
  it('is the key the rule reads', () => {
    expect(AI_MODEL_CHOICE_KEY).toBe('ai_model_choice');
  });

  it('is a plan-only AI feature, off unless a plan turns it on', () => {
    expect(getCapability('ai_model_choice')).toMatchObject({
      type: 'feature',
      group: 'ai',
      label: 'Choose the AI model',
      defaultValue: false,
      planConfigurable: true,
      workspaceOverridable: false,
      userVisible: true,
    });
    expect(getCapability('ai_model_choice')?.description).toMatch(/model/i);
  });

  it('is off for a plan that does not carry it, on only when a plan says so', () => {
    const without = resolveEffectiveEntitlements({ entitlements: { ai_assistant: true }, planLimits: {}, limitOverrides: null } as never, [], []);
    expect(without.features.ai_model_choice).toEqual({ value: false, source: 'default' });
    const withKey = resolveEffectiveEntitlements({ entitlements: { ai_model_choice: true }, planLimits: {}, limitOverrides: null } as never, [], []);
    expect(withKey.features.ai_model_choice).toEqual({ value: true, source: 'plan' });
  });

  it('needs no migration: no migration statement names it', () => {
    // The key as a word (308's table, workspace_ai_model_choice, is not the
    // key), in statements: 307's header comment mentions the key in prose.
    for (const file of readdirSync('database/migrations')) {
      const sql = readFileSync(`database/migrations/${file}`, 'utf8')
        .split('\n').filter((line) => !line.trim().startsWith('--')).join('\n');
      expect(sql, file).not.toMatch(/\bai_model_choice\b/);
    }
    // 308 does not name it even in its comments.
    expect(readFileSync('database/migrations/308_workspace_ai_model_choice.sql', 'utf8')).not.toMatch(/\bai_model_choice\b/);
  });

  it('is named and described in English, Persian and Turkish', () => {
    expect(capabilityLabel('ai_model_choice', 'en')).toBe('Choose the AI model');
    expect(capabilityLabel('ai_model_choice', 'fa')).toBe('انتخاب مدل هوش مصنوعی');
    expect(capabilityLabel('ai_model_choice', 'tr')).toBe('Yapay Zekâ Modelini Seçme');
    expect(capabilityDescription('ai_model_choice', 'fa')).toMatch(/[؀-ۿ]/);
    expect(capabilityDescription('ai_model_choice', 'tr')).toBeTruthy();
  });

  it('is a line of the plan card when the plan has it, in every language', () => {
    render(<PlanFeatures limits={{}} entitlements={{ ai_model_choice: true }} />);
    expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toContain('billing.plans.feat.ai_model_choice');
    for (const [code, locale] of locales) {
      expect((locale.billing.plans.feat as Record<string, string>).ai_model_choice, code).toBeTruthy();
    }
    expect((fa.billing.plans.feat as Record<string, string>).ai_model_choice).toMatch(/[؀-ۿ]/);
  });

  it('is not on the card when the plan does not have it', () => {
    document.body.innerHTML = '';
    render(<PlanFeatures limits={{}} entitlements={{ ai_model_choice: false, ai_assistant: true }} />);
    expect(screen.getAllByRole('listitem').map((li) => li.textContent)).not.toContain('billing.plans.feat.ai_model_choice');
  });
});

describe('the shared rule', () => {
  it('only exactly true turns it on', () => {
    expect(aiModelChoicePlanAllows(true)).toBe(true);
    for (const v of [false, 'true', 1, null, undefined, {}]) expect(aiModelChoicePlanAllows(v)).toBe(false);
  });

  it('owners and admins edit, members view, without the key everyone is locked', () => {
    expect(aiModelChoiceAccess({ planValue: true, role: 'owner' })).toBe('edit');
    expect(aiModelChoiceAccess({ planValue: true, role: 'admin' })).toBe('edit');
    expect(aiModelChoiceAccess({ planValue: true, role: 'agent' })).toBe('view');
    expect(aiModelChoiceAccess({ planValue: true, role: null, isPlatformAdmin: true })).toBe('edit');
    for (const role of ['owner', 'admin', 'agent']) expect(aiModelChoiceAccess({ planValue: false, role })).toBe('locked');
    expect(aiModelChoiceAccess({ planValue: false, role: null, isPlatformAdmin: true })).toBe('locked');
  });

  it('a model is offered only when enabled, offered to workspaces, not retired, priced and on a usable provider', () => {
    const ok = { selectable: true, workspaceSelectable: true, lifecycle: 'active' as const, priced: true, providerUsable: true };
    expect(isModelOfferedToWorkspaces(ok)).toBe(true);
    expect(isModelOfferedToWorkspaces({ ...ok, lifecycle: 'deprecated' })).toBe(true);
    for (const patch of [{ selectable: false }, { workspaceSelectable: false }, { lifecycle: 'retired' as const }, { priced: false }, { providerUsable: false }]) {
      expect(isModelOfferedToWorkspaces({ ...ok, ...patch }), JSON.stringify(patch)).toBe(false);
    }
  });
});
