/**
 * 306 — after the plan slugs' rename (owner, 2026-11-30: 'enterprise' →
 * 'business'), the hidden App Review plan's seed reads its limits from the
 * Business plan, slug 'business', falling back to 'enterprise' for a fresh
 * self-host chain, whose seed (239) still has 'enterprise'. Everything else
 * in the function is 293's, unchanged.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

const HEAD = 'CREATE OR REPLACE FUNCTION public.app_review_seed_plan()';
const GRANT = 'GRANT EXECUTE ON FUNCTION public.app_review_seed_plan() TO service_role;';

/** The function, from its CREATE to its grants. */
function seedPlan(file: string): string {
  const sql = readFileSync(`database/migrations/${file}`, 'utf8');
  return sql.slice(sql.indexOf(HEAD), sql.indexOf(GRANT) + GRANT.length);
}

describe('306 — the App Review seed reads the Business plan', () => {
  const sql = readFileSync('database/migrations/306_app_review_seed_plan_business.sql', 'utf8');
  const seed = seedPlan('306_app_review_seed_plan_business.sql');

  it("takes the limits from 'business', else 'enterprise'", () => {
    expect(seed).toMatch(
      /\(SELECT limits FROM public\.billing_plans\s+WHERE slug IN \('business', 'enterprise'\)\s+ORDER BY slug = 'business' DESC LIMIT 1\)/,
    );
    expect(seed).not.toContain("WHERE slug = 'enterprise'");
  });

  it("is otherwise 293's function, its grants included", () => {
    const previous = seedPlan('293_team_calls.sql');
    const unified = seed.replace(
      /\(SELECT limits FROM public\.billing_plans\s+WHERE slug IN \('business', 'enterprise'\)\s+ORDER BY slug = 'business' DESC LIMIT 1\)/,
      "(SELECT limits FROM public.billing_plans WHERE slug = 'enterprise')",
    );
    expect(unified).toBe(previous);
    expect(seed).toContain("'team_calls'");
    expect(seed).toContain("SET search_path TO 'public', 'pg_temp'");
    expect(seed).toContain('REVOKE ALL ON FUNCTION public.app_review_seed_plan() FROM PUBLIC, anon, authenticated;');
  });

  it('replaces only that function and writes no data', () => {
    expect(sql.match(/CREATE OR REPLACE FUNCTION/g)).toHaveLength(1);
    const statements = sql.replace(seed, '').replace(/--.*$/gm, '');
    expect(statements).not.toMatch(/\b(INSERT|UPDATE|DELETE|TRUNCATE|DROP|ALTER)\b/i);
    expect(statements).not.toMatch(/\bBEGIN\b|\bCOMMIT\b/i);
  });
});
