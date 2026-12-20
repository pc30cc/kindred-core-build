/**
 * New copy for the redesigned Super Admin pages of this group (2026-12).
 * Mounted as `adminPages.securityVerify` in every locale. Brand-neutral.
 */
export const adminSecurityVerifyEn = {
  eventsHint: 'Sign-in failures, rate limits and abuse signals, newest first.',
  blockHint: 'Requests from a blocked address are refused before they reach the app.',
  purposesHint: 'A purpose sends codes only when all of its gates are open.',
  activeCount: '{{count}} of {{total}} active',
};
export const adminSecurityVerifyFa: typeof adminSecurityVerifyEn = {
  eventsHint: 'ورودهای ناموفق، محدودیت‌های نرخ و نشانه‌های سوءاستفاده، جدیدترین در بالا.',
  blockHint: 'درخواست‌های یک نشانی مسدود پیش از رسیدن به برنامه رد می‌شوند.',
  purposesHint: 'هر کاربرد فقط وقتی کد می‌فرستد که همهٔ شرط‌هایش برقرار باشد.',
  activeCount: '{{count}} از {{total}} فعال',
};
export const adminSecurityVerifyTr: typeof adminSecurityVerifyEn = {
  eventsHint: 'Başarısız girişler, hız sınırları ve kötüye kullanım sinyalleri, en yenisi üstte.',
  blockHint: 'Engellenen bir adresten gelen istekler uygulamaya ulaşmadan reddedilir.',
  purposesHint: 'Bir amaç, yalnızca tüm koşulları açıkken kod gönderir.',
  activeCount: '{{count}} / {{total}} etkin',
};
