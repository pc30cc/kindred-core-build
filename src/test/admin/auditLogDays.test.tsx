/**
 * Super Admin → Audit logs: the chosen days are days of the person's own time
 * zone, the last one included.
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const asked = vi.hoisted(() => ({ last: {} as Record<string, unknown> }));
vi.mock('@/hooks/useAdmin', () => ({
  useAdminAuditLogs: (filters: Record<string, unknown>) => {
    asked.last = filters;
    return { data: { logs: [], total: 0, facets: { actions: [], entityTypes: [] } }, isLoading: false, isFetching: false };
  },
}));
vi.mock('@/i18n', () => ({
  useI18n: () => ({ locale: 'en', dir: 'ltr', t: (key: string) => key }),
  useTranslation: () => ({ locale: 'en', dir: 'ltr', t: (key: string) => key }),
}));

import AdminAuditLogsPage from '@/pages/admin/AuditLogsPage';

const zone = process.env.TZ;
beforeAll(() => { process.env.TZ = 'Asia/Tehran'; });
afterAll(() => { if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone; });

describe('the date range', () => {
  it('runs from the start of the first day to the end of the last, here', () => {
    render(<AdminAuditLogsPage />);
    expect(asked.last).toMatchObject({ from: '', to: '' });
    fireEvent.change(screen.getByLabelText('admin.audit.filters.from'), { target: { value: '2026-12-31' } });
    fireEvent.change(screen.getByLabelText('admin.audit.filters.to'), { target: { value: '2026-12-31' } });
    expect(asked.last).toMatchObject({ from: '2026-12-30T20:30:00.000Z', to: '2026-12-31T20:30:00.000Z' });
  });
});
