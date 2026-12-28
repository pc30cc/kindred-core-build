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

const state = vi.hoisted(() => ({ dict: {} as unknown, asked: {} as Record<string, unknown> }));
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
  useAdminAuditLogs: (filters: Record<string, unknown>) => (state.asked = filters, {
    data: { logs: LOGS, total: 3, facets: { actions: [...LOGS.map((l) => l.action), 'admin.storage_provider.updated'], entityTypes: LOGS.map((l) => l.entity_type) } }, isLoading: false, isFetching: false,
  }),
}));

import AdminAuditLogsPage from '@/pages/admin/AuditLogsPage';
import { trailActionWords, trailEntityWords, trailOptions } from '@/lib/adminTrailWords';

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

describe('every name the platform writes has words', () => {
  const ACTIONS = [
    'platform_call_center.update', 'map_geo.settings.update', 'map_geo.maxmind.update_requested', 'push.dispatch_log.purge',
    'admin.ai_billing.price_published', 'admin.ai_billing.exchange_rate_changed', 'admin.ai_billing.multiplier_changed', 'admin.ai_billing.mode_changed',
    'admin.ai_model.price_published', 'admin.ai_model.suggestions_imported', 'admin.ai_provider.imported', 'admin.ai_provider.key_removed',
    'admin.ai_legacy_key.removed', 'admin.ai_profile.measured', 'admin.ai_profile.public_prices', 'ai.model_choice.update', 'ai_answer_languages_updated',
    'billing.admin_adjust', 'billing.card_transfer_approved', 'widget_settings.debug_mode_changed', 'call_recording.legal_hold.enable',
    'admin.visitor_languages.changed', 'admin.visitor_mail_languages.changed',
  ];
  const TABLES = [
    'ai_agent_settings', 'platform_branding', 'app_runtime_config', 'ai_platform_providers', 'ai_billing', 'billing_gateway', 'billing_plan', 'billing_account',
    'billing_card_transfer', 'email_suppressions', 'platform_ai_agent_settings', 'platform_call_center_settings', 'push_dispatch_log',
    'visitor_languages', 'widget_edition_settings', 'workspace_ai_model_choice', 'workspace_subscription', 'user_phone_verification', 'call_recording',
  ];
  it.each([['Persian', fa], ['Turkish', tr]])('%s', (_name, dict) => {
    state.dict = dict;
    const { things, verbs } = dict.adminPages.auditSupport.audit.trail;
    const lines = ACTIONS.map((action) => trailActionWords(t, action).split(': '));
    expect(lines.filter(([thing, verb]) => !Object.values(things).includes(thing) || !Object.values(verbs).includes(verb))).toEqual([]);
    expect(TABLES.filter((table) => !(Object.values(things) as string[]).includes(trailEntityWords(t, table)))).toEqual([]);
  });
});

describe('the search and the filter', () => {
  const search = (text: string) => {
    const box = screen.getByPlaceholderText(fa.admin.audit.searchPlaceholder);
    fireEvent.change(box, { target: { value: text } });
    fireEvent.keyDown(box, { key: 'Enter' });
  };

  it('find a row by the words it shows, and an address typed in Persian digits', () => {
    state.dict = fa;
    render(<AdminAuditLogsPage />);
    search('ذخيره سازی');
    expect(state.asked).toMatchObject({
      search: 'ذخيره سازی', searchActions: 'admin.storage_provider.changed,admin.storage_provider.updated', searchEntityTypes: '',
    });
    search('۲۰۳.۰.۱۱۳.۹');
    expect(state.asked).toMatchObject({ search: '203.0.113.9', searchActions: '', searchEntityTypes: '' });
  });

  it('two names with the same words are one choice', () => {
    expect(trailOptions(['admin.plan.updated', 'admin.user.blocked', 'admin.plan.changed'], (name) => trailActionWords(t, name)).map(({ codes }) => codes))
      .toEqual([['admin.plan.updated', 'admin.plan.changed'], ['admin.user.blocked']]);
  });
});
