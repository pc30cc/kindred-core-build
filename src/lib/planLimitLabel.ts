/**
 * A plan limit as the panel writes it. The server answers an unlimited limit
 * with the most the platform does and names its key in `unlimited`; the
 * person reads the word, never that number.
 */
import { isUnlimited } from '../../shared/planLimits';

export interface PlanLimitsAnswer {
  limits: Record<string, number>;
  unlimited?: string[];
}

export function limitIsUnlimited(answer: PlanLimitsAnswer | null | undefined, key: string): boolean {
  return Boolean(answer && (answer.unlimited?.includes(key) || isUnlimited(answer.limits[key])));
}

/** The limit's number, or `unlimitedText` when the plan does not limit it. */
export function limitLabel(answer: PlanLimitsAnswer | null | undefined, key: string, unlimitedText: string): string | number {
  return limitIsUnlimited(answer, key) ? unlimitedText : answer?.limits[key] ?? 0;
}
