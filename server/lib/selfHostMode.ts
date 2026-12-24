/**
 * SELF_HOST_BILLING_MODE=unlimited: this installation was deliberately started
 * without plan limits. It is the process's own environment, the same for every
 * request and every worker, never a client's word; anything but that exact
 * value (unset included, as on every hosted deployment) keeps the plans.
 */
export function selfHostBillingUnlimited(): boolean {
  return process.env.SELF_HOST_BILLING_MODE === 'unlimited';
}
