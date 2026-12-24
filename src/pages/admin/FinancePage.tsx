/**
 * Super Admin — unified Auditing & Finance workspace.
 *
 * Previously the platform exposed three disconnected entries (billing, AI
 * billing, audit logs) that overlapped conceptually. They are now a single
 * section with explicit tabs so an operator always knows where money, AI cost
 * and the change trail live. The underlying pages are unchanged — this page
 * only composes them.
 */
import { useCallback } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Badge } from '@/components/ui/badge';
import { Tabs, TabsContent } from '@/components/ui/tabs';
import { AdminPageHeader, AdminTabsList, AdminTabsTrigger } from '@/components/admin/AdminUi';
import { useSearchParams } from 'react-router-dom';
import { Building2, CreditCard, Landmark, Sparkles, FileText, TrendingUp, Wallet } from 'lucide-react';
import { useTranslation } from '@/i18n';
import AdminAiBillingPage from './AiBillingPage';
import AdminAuditLogsPage from './AuditLogsPage';
import RevenueTab from './finance/RevenueTab';
import AccountsTab from './finance/AccountsTab';
import { GatewaysTab } from './finance/FinanceConfigTabs';
import CardTransfersTab from './finance/CardTransfersTab';
import { useEdition } from '@/hooks/useEdition';
import { adminSimpleBillingApi } from '@/lib/adminSimpleBillingApi';

/**
 * The simple billing's monthly revenue and accounts (phase 6), gateways, AI
 * cost and the audit trail. Plans are edited in their own page (/admin/plans).
 */
const TABS = ['revenue', 'accounts', 'cardTransfers', 'gateways', 'ai', 'audit'] as const;
type TabKey = (typeof TABS)[number];

const LABELS: Record<'fa' | 'en' | 'tr', Record<TabKey, string>> = {
  fa: { revenue: 'درآمد', accounts: 'حساب‌ها', cardTransfers: 'کارت به کارت', gateways: 'درگاه‌ها', ai: 'هوش مصنوعی', audit: 'حسابرسی' },
  en: { revenue: 'Revenue', accounts: 'Accounts', cardTransfers: 'Card to card', gateways: 'Gateways', ai: 'AI', audit: 'Audit' },
  tr: { revenue: 'Gelir', accounts: 'Hesaplar', cardTransfers: 'Karttan karta', gateways: 'Sağlayıcılar', ai: 'Yapay zeka', audit: 'Denetim' },
};

const ICONS: Record<TabKey, typeof CreditCard> = {
  revenue: TrendingUp, accounts: Wallet, cardTransfers: Building2, gateways: CreditCard, ai: Sparkles, audit: FileText,
};

const PENDING_TRANSFERS = ['admin', 'card-transfers', 'pending-count'] as const;

export default function AdminFinancePage() {
  const { t, locale } = useTranslation();
  const { isIran } = useEdition();
  const [params, setParams] = useSearchParams();
  // Card to card is the Iranian edition's only.
  const tabs = TABS.filter((key) => key !== 'cardTransfers' || isIran);
  const raw = params.get('tab') as TabKey | null;
  const tab: TabKey = raw && tabs.includes(raw) ? raw : tabs[0];
  const lang = (['fa', 'en', 'tr'] as const).includes(locale as never) ? (locale as 'fa' | 'en' | 'tr') : 'en';
  const labels = LABELS[lang];

  // How many card-to-card requests wait for a review, on the tab itself: read
  // on every tab of the page, and told by the tab's own list when it is open.
  const queryClient = useQueryClient();
  const { data: pendingTransfers = 0 } = useQuery({
    queryKey: PENDING_TRANSFERS,
    queryFn: async () => (await adminSimpleBillingApi.listCardTransfers('pending')).pending,
    enabled: isIran,
    refetchInterval: 60_000,
  });
  const onPending = useCallback((count: number) => { queryClient.setQueryData(PENDING_TRANSFERS, count); }, [queryClient]);

  const setTab = (value: string) => {
    const next = new URLSearchParams(params);
    next.set('tab', value);
    setParams(next, { replace: true });
  };

  return (
    <div className="space-y-6">
      <AdminPageHeader
        icon={Landmark}
        title={t('admin.finance.title' as never)}
        description={t('admin.finance.subtitle' as never)}
      />

      <Tabs value={tab} onValueChange={setTab} className="space-y-6">
        <AdminTabsList>
          {tabs.map((key) => {
            const Icon = ICONS[key];
            return (
              <AdminTabsTrigger key={key} value={key}>
                <Icon className="h-4 w-4" />
                {labels[key]}
                {key === 'cardTransfers' && pendingTransfers > 0 && (
                  <Badge
                    variant="destructive"
                    className="px-1.5 py-0 text-[10px] tabular-nums"
                    title={t('admin.simpleBilling.cardTransfer.pendingCount' as never, { count: pendingTransfers.toLocaleString(locale) })}
                    data-testid="finance-pending-transfers"
                  >
                    {pendingTransfers.toLocaleString(locale)}
                  </Badge>
                )}
              </AdminTabsTrigger>
            );
          })}
        </AdminTabsList>

        <TabsContent value="revenue" className="mt-0"><RevenueTab /></TabsContent>
        <TabsContent value="accounts" className="mt-0"><AccountsTab /></TabsContent>
        {isIran && <TabsContent value="cardTransfers" className="mt-0"><CardTransfersTab onPending={onPending} /></TabsContent>}
        <TabsContent value="gateways" className="mt-0"><GatewaysTab /></TabsContent>
        <TabsContent value="ai" className="mt-0"><AdminAiBillingPage /></TabsContent>
        <TabsContent value="audit" className="mt-0"><AdminAuditLogsPage /></TabsContent>
      </Tabs>
    </div>
  );
}

