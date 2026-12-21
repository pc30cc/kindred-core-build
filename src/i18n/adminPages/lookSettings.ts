/**
 * New copy for the redesigned Super Admin pages of this group (2026-12).
 * Mounted as `adminPages.lookSettings` in every locale. Brand-neutral.
 */
export const adminLookSettingsEn = {
  domains: {
    total: 'All domains',
    verified: 'Verified',
    pending: 'Awaiting verification',
    primary: 'Primary domains',
    listTitle: 'Workspace domains',
    listHint: 'The website a workspace registered is fixed and cannot be edited.',
    fixed: 'Registered website',
  },
  flags: {
    total: 'All flags',
    on: 'On',
    off: 'Off',
    listTitle: 'Platform flags',
    listHint: 'A change applies to every workspace at once.',
  },
};
export const adminLookSettingsFa: typeof adminLookSettingsEn = {
  domains: {
    total: 'همهٔ دامنه‌ها',
    verified: 'تأییدشده',
    pending: 'در انتظار تأیید',
    primary: 'دامنه‌های اصلی',
    listTitle: 'دامنه‌های فضاهای کاری',
    listHint: 'وب‌سایتی که فضای کاری ثبت کرده ثابت است و ویرایش نمی‌شود.',
    fixed: 'وب‌سایت ثبت‌شده',
  },
  flags: {
    total: 'همهٔ پرچم‌ها',
    on: 'روشن',
    off: 'خاموش',
    listTitle: 'پرچم‌های پلتفرم',
    listHint: 'هر تغییر هم‌زمان روی همهٔ فضاهای کاری اعمال می‌شود.',
  },
};
export const adminLookSettingsTr: typeof adminLookSettingsEn = {
  domains: {
    total: 'Tüm alan adları',
    verified: 'Doğrulanmış',
    pending: 'Doğrulama bekliyor',
    primary: 'Birincil alan adları',
    listTitle: 'Çalışma alanı alan adları',
    listHint: 'Bir çalışma alanının kaydettiği web sitesi sabittir ve düzenlenemez.',
    fixed: 'Kayıtlı web sitesi',
  },
  flags: {
    total: 'Tüm bayraklar',
    on: 'Açık',
    off: 'Kapalı',
    listTitle: 'Platform bayrakları',
    listHint: 'Bir değişiklik tüm çalışma alanlarına aynı anda uygulanır.',
  },
};
