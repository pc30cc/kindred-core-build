/**
 * The coupons a workspace wrote for its widget (server/routes/widgetCoupons.ts;
 * docs/visitor-widget/P4.md §4.5). Errors are AiAgentApiError: `code` is the
 * server's; an `invalid_coupon` names its field and problem in the body, a
 * `version_conflict` carries the coupon as it is now.
 */
import { AiAgentApiError, jsonFetch } from '@/lib/ai-agent/client';
import type { CouponInput, CouponProblem, WorkspaceCoupon } from '../../../shared/widgetShop';

export interface CouponStore { origin: string; name: string }

export interface CouponsList {
  coupons: WorkspaceCoupon[];
  /** The plan has the coupons. */
  allowed: boolean;
  /** What a coupon may be tied to: the connected stores. */
  stores: CouponStore[];
}

/** What the Inbox offers: only those a visitor could use now. */
export interface SendableCoupon {
  id: string; title: string; code: string; ends_at: string | null;
  /** The address of the only store it is good for; null = any. */
  store?: string | null;
}

const base = (workspaceId: string) => `/api/widget-coupons/${encodeURIComponent(workspaceId)}`;
const one = (workspaceId: string, id: string) => `${base(workspaceId)}/${encodeURIComponent(id)}`;

export const couponsApi = {
  list: async (workspaceId: string, signal?: AbortSignal): Promise<CouponsList> => {
    const { coupons, allowed, stores } = await jsonFetch<Partial<CouponsList>>(base(workspaceId), { signal });
    return { coupons: coupons ?? [], allowed: allowed === true, stores: stores ?? [] };
  },
  create: async (workspaceId: string, coupon: CouponInput): Promise<WorkspaceCoupon> =>
    (await jsonFetch<{ coupon: WorkspaceCoupon }>(base(workspaceId), { method: 'POST', body: JSON.stringify(coupon) })).coupon,
  /** `version`: the coupon this save was made from. */
  update: async (workspaceId: string, id: string, coupon: CouponInput & { version: number }): Promise<WorkspaceCoupon> =>
    (await jsonFetch<{ coupon: WorkspaceCoupon }>(one(workspaceId, id), { method: 'PATCH', body: JSON.stringify(coupon) })).coupon,
  remove: (workspaceId: string, id: string) => jsonFetch<unknown>(one(workspaceId, id), { method: 'DELETE' }),
  sendable: async (workspaceId: string, signal?: AbortSignal): Promise<SendableCoupon[]> =>
    (await jsonFetch<{ coupons?: SendableCoupon[] }>(`${base(workspaceId)}/sendable`, { signal })).coupons ?? [],
};

/** The refusal's code. The Inbox's send (conversations-api) throws it as the error's words. */
export const couponErrorCode = (err: unknown): string =>
  (err instanceof AiAgentApiError ? err.code : err instanceof Error ? err.message : null) || 'generic';

const bodyOf = (err: unknown) => (err instanceof AiAgentApiError ? err.body : null) as Record<string, unknown> | null;

export const COUPON_FIELDS = ['code', 'title', 'terms', 'success', 'store_origin', 'starts_at', 'ends_at', 'enabled'] as const satisfies readonly (keyof CouponInput)[];
const PROBLEMS: readonly CouponProblem[] = ['required', 'too_long', 'invalid', 'dates_order'];

/** What a 400 `invalid_coupon` says is wrong, and where. */
export function refusedCouponField(err: unknown): { field: keyof CouponInput; problem: CouponProblem } | null {
  if (couponErrorCode(err) !== 'invalid_coupon') return null;
  const body = bodyOf(err);
  const field = COUPON_FIELDS.find((name) => name === body?.field);
  return field ? { field, problem: PROBLEMS.find((p) => p === body?.problem) ?? 'invalid' } : null;
}

/** The coupon somebody else saved meanwhile (409 `version_conflict`). */
export function conflictingCoupon(err: unknown): WorkspaceCoupon | null {
  if (couponErrorCode(err) !== 'version_conflict') return null;
  const coupon = bodyOf(err)?.coupon as WorkspaceCoupon | undefined;
  return coupon && typeof coupon.id === 'string' ? coupon : null;
}

/** A coupon without what only the server writes. */
export const couponInputOf = ({ code, title, terms, success, store_origin, starts_at, ends_at, enabled }: WorkspaceCoupon): CouponInput =>
  ({ code, title, terms, success, store_origin, starts_at, ends_at, enabled });
