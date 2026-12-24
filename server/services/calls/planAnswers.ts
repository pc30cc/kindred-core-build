/**
 * How a call route answers a plan that said no, and one that could not be
 * read. The second is an outage to try again, never a plan to upgrade.
 */

/** 503, when the composer's refusal comes from a plan or switches it could not read. */
export const CALL_PLAN_UNREADABLE_BODY = { error: 'entitlement_status_unavailable', retryable: true } as const;

/** The status of a call limit's refusal: at the limit, not to be checked now, or not in the plan. */
export function planCeilingStatus(reason: string | undefined): 429 | 503 | 403 {
  if (reason === 'plan_limit_reached') return 429;
  return reason === 'usage_unavailable' ? 503 : 403;
}
