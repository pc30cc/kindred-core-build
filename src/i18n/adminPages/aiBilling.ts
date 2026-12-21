/**
 * New copy for the redesigned Super Admin pages of this group (2026-12).
 * Mounted as `adminPages.aiBilling` in every locale. Brand-neutral.
 */
export const adminAiBillingEn = {
  modeEnforced: 'Enforced',
  modeMeter: 'Meter only',
  issuesOpen: '{{count}} open issues',
  healthy: 'Billing is healthy',
};

export const adminAiBillingFa: typeof adminAiBillingEn = {
  modeEnforced: 'اعمال محدودیت',
  modeMeter: 'فقط اندازه‌گیری',
  issuesOpen: '{{count}} مورد باز',
  healthy: 'صورت‌حساب سالم است',
};

export const adminAiBillingTr: typeof adminAiBillingEn = {
  modeEnforced: 'Zorunlu',
  modeMeter: 'Yalnızca ölçüm',
  issuesOpen: '{{count}} açık sorun',
  healthy: 'Faturalandırma sağlıklı',
};
