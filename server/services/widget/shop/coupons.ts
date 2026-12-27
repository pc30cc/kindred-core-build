/**
 * The coupons a workspace wrote for its widget (`workspace_coupons`, migration
 * 451; shared/widgetShop.ts), as every reader gets them: checked on the way
 * out, so that a row written by hand is never more than what the editor could
 * save. A code leaves the server only through the visitor's own read of a
 * message that names the coupon, and the panel of its owner and admins.
 */
import type { ServiceClient } from '../../../supabase.js';
import { isRelationMissing } from '../../billing/entitlementParse.js';
import { cleanCouponInput, SHOP_LIMITS, type WorkspaceCoupon } from '../../../../shared/widgetShop.js';

export const COUPON_COLUMNS = 'id, workspace_id, code, title, terms, success, store_origin, starts_at, ends_at, enabled, version, updated_at';

/** 451 is not applied: the workspace has no coupon. */
export const isCouponsTableMissing = (error: { code?: string; message?: string } | null | undefined): boolean => isRelationMissing(error, 'workspace_coupons');

export function couponOf(row: Record<string, unknown>): WorkspaceCoupon | null {
  const iso = (v: unknown) => (v == null ? null : Number.isNaN(Date.parse(String(v))) ? String(v) : new Date(String(v)).toISOString());
  const clean = cleanCouponInput({ ...row, starts_at: iso(row.starts_at), ends_at: iso(row.ends_at) });
  return typeof row.id === 'string' && clean.ok ? { ...clean.value, id: row.id, version: Number(row.version) || 1 } : null;
}

/** Every coupon of the workspace, the newest first. None before 451. Throws when they cannot be read. */
export async function readCoupons(sb: ServiceClient, workspaceId: string): Promise<WorkspaceCoupon[]> {
  const { data, error } = await sb.from('workspace_coupons').select(COUPON_COLUMNS).eq('workspace_id', workspaceId)
    .order('created_at', { ascending: false }).order('id').limit(SHOP_LIMITS.coupons);
  if (error) {
    if (isCouponsTableMissing(error)) return [];
    throw new Error(`reading coupons: ${error.message}`);
  }
  return ((data ?? []) as unknown as Array<Record<string, unknown>>).flatMap((row) => couponOf(row) ?? []);
}

/** One coupon of the workspace, or null. Throws when it cannot be read. */
export async function readCoupon(sb: ServiceClient, workspaceId: string, id: string): Promise<WorkspaceCoupon | null> {
  const { data, error } = await sb.from('workspace_coupons').select(COUPON_COLUMNS).eq('workspace_id', workspaceId).eq('id', id).maybeSingle();
  if (error) {
    if (isCouponsTableMissing(error)) return null;
    throw new Error(`reading a coupon: ${error.message}`);
  }
  return data ? couponOf(data as unknown as Record<string, unknown>) : null;
}
