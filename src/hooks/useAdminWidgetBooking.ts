/**
 * Super Admin → Widget settings: the brand's booking link
 * (GET / PUT /api/admin/widget-booking, the running edition's; migration 449c,
 * shared/widgetBooking.ts). A failed request keeps the server's code, so the
 * card explains it in the dashboard's language.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { API_BASE } from '@/lib/api';
import type { Edition } from '../../shared/edition';

export interface AdminWidgetBooking {
  edition: Edition;
  /** False before migration 449c: nothing can be saved. */
  ready: boolean;
  bookingUrl: string | null;
  updatedAt: string | null;
}

/** A failed read or save; `message` is the server's code. */
export class WidgetBookingError extends Error {}

export const ADMIN_WIDGET_BOOKING_QUERY_KEY = ['admin', 'widget-booking'] as const;

async function bookingFetch(init?: RequestInit): Promise<AdminWidgetBooking> {
  const res = await fetch(`${API_BASE}/api/admin/widget-booking`, {
    credentials: 'include',
    ...init,
    headers: { 'Content-Type': 'application/json' },
  });
  const body = (await res.json().catch(() => ({}))) as { error?: unknown };
  if (!res.ok) throw new WidgetBookingError(typeof body.error === 'string' ? body.error : `HTTP ${res.status}`);
  return body as unknown as AdminWidgetBooking;
}

export function useAdminWidgetBooking() {
  return useQuery({ queryKey: ADMIN_WIDGET_BOOKING_QUERY_KEY, queryFn: () => bookingFetch() });
}

export function useSaveAdminWidgetBooking() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (bookingUrl: string | null) => bookingFetch({ method: 'PUT', body: JSON.stringify({ bookingUrl }) }),
    onSuccess: (data) => {
      qc.setQueryData(ADMIN_WIDGET_BOOKING_QUERY_KEY, data);
      // The platform's own workspace reads it with its templates.
      void qc.invalidateQueries({ queryKey: ['widget-catalog'] });
    },
  });
}
