/** The workspace's coupons: for Widget → Shopping, and those the Inbox can send. */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AiAgentApiError } from '@/lib/ai-agent/client';
import { contentTranslationsKey } from '@/lib/content-translations-api';
import type { CouponInput, WorkspaceCoupon } from '../../../shared/widgetShop';
import { couponsApi, type CouponsList } from './api';

const couponsKey = (workspaceId: string | undefined) => ['widget-coupons', workspaceId] as const;
const sendableKey = (workspaceId: string | undefined) => ['widget-coupons-sendable', workspaceId] as const;

/** A refusal is an answer: asking again gives the same one. */
const retry = (failures: number, err: unknown) => failures < 2 && !(err instanceof AiAgentApiError && err.status >= 400 && err.status < 500);

export function useCoupons(workspaceId: string | undefined, options: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: couponsKey(workspaceId),
    queryFn: ({ signal }) => couponsApi.list(workspaceId!, signal),
    enabled: !!workspaceId && options.enabled !== false,
    retry,
  });
}

/** One that ends goes from the menu within a minute; the server refuses it at once. */
export function useSendableCoupons(workspaceId: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: sendableKey(workspaceId),
    queryFn: ({ signal }) => couponsApi.sendable(workspaceId!, signal),
    enabled: !!workspaceId && enabled,
    staleTime: 60_000,
    retry,
  });
}

export type CouponChange = { create: CouponInput } | { update: WorkspaceCoupon; to: CouponInput };

/** Every change is a button or a switch of the page: nothing here saves by itself. */
export function useCouponChanges(workspaceId: string | undefined) {
  const qc = useQueryClient();
  const reread = () => {
    void qc.invalidateQueries({ queryKey: couponsKey(workspaceId) });
    void qc.invalidateQueries({ queryKey: sendableKey(workspaceId) });
    // Its texts are the workspace's to translate.
    void qc.invalidateQueries({ queryKey: contentTranslationsKey(workspaceId) });
  };
  const show = (change: (coupons: WorkspaceCoupon[]) => WorkspaceCoupon[]) =>
    qc.setQueryData<CouponsList>(couponsKey(workspaceId), (now) => now && { ...now, coupons: change(now.coupons) });

  const save = useMutation({
    mutationFn: (change: CouponChange) => ('create' in change
      ? couponsApi.create(workspaceId!, change.create)
      : couponsApi.update(workspaceId!, change.update.id, { ...change.to, version: change.update.version })),
    onSuccess: (coupon) => show((coupons) => (coupons.some((c) => c.id === coupon.id) ? coupons.map((c) => (c.id === coupon.id ? coupon : c)) : [coupon, ...coupons])),
    // After a refusal too: somebody else's change is what is there now.
    onSettled: reread,
  });
  const remove = useMutation({
    mutationFn: (id: string) => couponsApi.remove(workspaceId!, id),
    onSuccess: (_ok, id) => show((coupons) => coupons.filter((c) => c.id !== id)),
    onSettled: reread,
  });
  return { save, remove };
}
