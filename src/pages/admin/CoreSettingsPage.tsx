/**
 * Super Admin → Core settings.
 *
 * A tabbed home for platform-wide behaviour switches that are not tied to a
 * single subsystem. First tab: signup (open/closed, email verification
 * method + gate, default plan),
 * which is stored on `platform_settings` and resolved server-side.
 * Support: which workspace answers operators who ask the platform's team for
 * help (`platform_support_settings`, docs/PLATFORM_SUPPORT.md).
 */
import { useState } from 'react';
import { Tabs, TabsContent } from '@/components/ui/tabs';
import { LifeBuoy, SlidersHorizontal, UserPlus } from 'lucide-react';
import { AdminPageHeader, AdminTabsList, AdminTabsTrigger } from '@/components/admin/AdminUi';
import { useTranslation, type TranslationKey } from '@/i18n';
import SignupAccessCard from './verification/SignupAccessCard';
import SignupDeliveryCard from './verification/SignupDeliveryCard';
import SignupPlanCard from './verification/SignupPlanCard';
import PlatformSupportCard from './support/PlatformSupportCard';

export default function CoreSettingsPage() {
  const { t } = useTranslation();
  const [tab, setTab] = useState('signup');

  return (
    <div className="space-y-6">
      <AdminPageHeader
        icon={SlidersHorizontal}
        title={t('admin.coreSettings.title' as TranslationKey)}
        description={t('admin.coreSettings.subtitle' as TranslationKey)}
      />

      <Tabs value={tab} onValueChange={setTab} className="space-y-4">
        <AdminTabsList>
          <AdminTabsTrigger value="signup"><UserPlus className="h-4 w-4" />{t('admin.coreSettings.tabSignup' as TranslationKey)}</AdminTabsTrigger>
          <AdminTabsTrigger value="support"><LifeBuoy className="h-4 w-4" />{t('admin.coreSettings.tabSupport' as TranslationKey)}</AdminTabsTrigger>
        </AdminTabsList>

        <TabsContent value="signup" className="mt-0 space-y-4">
          <SignupAccessCard />
          <SignupDeliveryCard />
          <SignupPlanCard />
        </TabsContent>

        <TabsContent value="support" className="mt-0 space-y-4">
          <PlatformSupportCard />
        </TabsContent>
      </Tabs>
    </div>
  );
}
