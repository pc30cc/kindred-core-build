/**
 * A plan's pricing-page tab (migration 305, owner 2026-11-30). The pricing
 * pages of WebYar (webyarlanding) and RESPOK (spok) show the plans in two
 * tabs, «پشتیبانی انسانی» (Human support) and «انسان + هوش مصنوعی»
 * (Human + AI); the Super Admin puts each plan in one
 * (billing_plans.pricing_group) and marks the plans that wear the
 * «پیشنهادی» / Most popular badge (billing_plans.is_popular).
 *
 * One rule for the server (GET /api/plans, the plan editor's whitelist, the
 * billing page's plan list) and the panel (Super Admin → Plans, the plan
 * picker): anything but 'human_ai', a missing value before 305 included,
 * is 'human'.
 */
export const PRICING_GROUPS = ['human', 'human_ai'] as const;
export type PricingGroup = (typeof PRICING_GROUPS)[number];

export function pricingGroupOf(value: unknown): PricingGroup {
  return value === 'human_ai' ? 'human_ai' : 'human';
}

/** The billing_plans columns migration 305 adds: a read naming them falls back without them before 305. */
export const PLAN_COLUMNS_305 = ['pricing_group', 'is_popular'] as const;
