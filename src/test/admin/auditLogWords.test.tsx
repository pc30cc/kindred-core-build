/**
 * Super Admin → Audit log: a row says what was changed and on which page in
 * the reader's language, never a path; opened, it lists the fields that were
 * sent. The filters show the same words and still send the row's own names.
 */
import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import en from '@/i18n/locales/en';
import fa from '@/i18n/locales/fa';
import tr from '@/i18n/locales/tr';

const state = vi.hoisted(() => ({ dict: {} as unknown }));
const t = (key: string, params: Record<string, unknown> = {}) => {
  const text = key.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], state.dict);
  return String(text ?? key).replace(/\{\{(\w+)\}\}/g, (_m, k) => String(params[k] ?? ''));
};
vi.mock('@/i18n', () => ({
  useI18n: () => ({ locale: 'en', dir: 'ltr', t }), useTranslation: () => ({ locale: 'en', dir: 'ltr', t }),
}));
const row = (id: string, over: { action: string; entity_type: string; new_value?: unknown }) => ({
  id, workspace_id: null, user_id: 'u', entity_id: null, old_value: null, new_value: null, ip_address: null, created_at: '2026-12-01T00:00:00Z', ...over,
});
const LOGS = [
  row('1', { action: 'admin.storage_provider.changed', entity_type: 'admin.providers',
    new_value: { method: 'PUT', route: '/api/admin/providers/storage/:providerName', ids: { providerName: 's3' }, fields: ['enabled', 'config.region'] } }),
  row('2', { action: 'admin.user.blocked', entity_type: 'user' }),
  row('3', { action: 'commerce.pairing.approved', entity_type: 'commerce_connection', new_value: { a: 1 } }),
];
vi.mock('@/hooks/useAdmin', () => ({
  useAdminAuditLogs: () => ({
    data: { logs: LOGS, total: 3, facets: { actions: LOGS.map((l) => l.action), entityTypes: LOGS.map((l) => l.entity_type) } }, isLoading: false, isFetching: false,
  }),
}));

import AdminAuditLogsPage from '@/pages/admin/AuditLogsPage';

afterEach(() => { document.body.innerHTML = ''; });

describe('the change trail in words', () => {
  it.each([
    ['English', en, 'Storage provider: changed', 'Providers', 'User account: blocked'],
    ['Persian', fa, 'سرویس‌دهندهٔ ذخیره‌سازی: تغییر کرد', fa.admin.nav.providers, 'حساب کاربر: مسدود شد'],
    ['Turkish', tr, 'Depolama sağlayıcısı: değiştirildi', tr.admin.nav.providers, 'Kullanıcı hesabı: engellendi'],
  ])('%s', (_name, dict, change, page, blocked) => {
    state.dict = dict;
    render(<AdminAuditLogsPage />);
    const table = within(screen.getByRole('table'));
    const line = table.getByText(change).closest('tr')!;
    expect(within(line).getByText(page)).toBeInTheDocument();
    expect(table.getByText(blocked)).toBeInTheDocument();
    expect(table.getByText('Commerce Pairing Approved')).toBeInTheDocument();
    expect(table.queryByText(/\/api\//)).toBeNull();

    fireEvent.click(line);
    expect(table.getByText(dict.adminPages.auditSupport.audit.trail.fields)).toBeInTheDocument();
    expect(table.getByText('config.region')).toBeInTheDocument();
  });
});
