/**
 * Whether this process serves an install that runs without plan limits
 * (SELF_HOST_BILLING_MODE=unlimited): a deployment's own choice, read from
 * the environment only. Every entitlement, module, channel and plan reader
 * follows it unless its caller says otherwise (middleware/featureGating.ts).
 */
export function selfHostBillingUnlimited(): boolean {
  return process.env.SELF_HOST_BILLING_MODE === 'unlimited';
}
