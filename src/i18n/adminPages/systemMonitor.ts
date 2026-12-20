/**
 * New copy for the redesigned Super Admin pages of this group (2026-12).
 * Mounted as `adminPages.systemMonitor` in every locale. Brand-neutral.
 */
export const adminSystemMonitorEn = {
  system: {
    description: 'Health, live signals and reliability of the platform at a glance.',
    openMonitoring: 'Open monitoring',
    reliabilityHint: 'Last 24 hours',
    workspaceHealthHint: 'Workspaces by their latest health score.',
    runtimeHint: 'Values the platform reads at run time; credentials are never shown.',
    healthHint: 'Core services the panel depends on.',
    realtimeHint: 'Realtime signals in the last hour.',
    performanceHint: 'The busiest endpoints in the last hour.',
    requests: 'Requests',
  },
  observability: {
    countersHint: 'Click a metric to filter the recent events.',
    eventsHint: 'The latest 100 events, refreshed every 30 seconds.',
    metrics: 'Metrics',
    events: 'Events',
  },
};
export const adminSystemMonitorFa: typeof adminSystemMonitorEn = {
  system: {
    description: 'سلامت، سیگنال‌های زنده و پایداری پلتفرم در یک نگاه.',
    openMonitoring: 'باز کردن پایش',
    reliabilityHint: '۲۴ ساعت گذشته',
    workspaceHealthHint: 'فضاهای کاری بر اساس آخرین امتیاز سلامتشان.',
    runtimeHint: 'مقدارهایی که پلتفرم هنگام اجرا می‌خواند؛ اطلاعات محرمانه هرگز نشان داده نمی‌شود.',
    healthHint: 'سرویس‌های اصلی‌ای که پنل به آن‌ها وابسته است.',
    realtimeHint: 'سیگنال‌های بلادرنگ در یک ساعت گذشته.',
    performanceHint: 'پرترافیک‌ترین مسیرها در یک ساعت گذشته.',
    requests: 'درخواست‌ها',
  },
  observability: {
    countersHint: 'روی یک شاخص بزنید تا رویدادهای اخیر فیلتر شود.',
    eventsHint: '۱۰۰ رویداد آخر، هر ۳۰ ثانیه به‌روز می‌شود.',
    metrics: 'شاخص‌ها',
    events: 'رویدادها',
  },
};
export const adminSystemMonitorTr: typeof adminSystemMonitorEn = {
  system: {
    description: 'Platformun sağlığı, canlı sinyalleri ve güvenilirliği tek bakışta.',
    openMonitoring: 'İzlemeyi aç',
    reliabilityHint: 'Son 24 saat',
    workspaceHealthHint: 'Son sağlık puanlarına göre çalışma alanları.',
    runtimeHint: 'Platformun çalışırken okuduğu değerler; kimlik bilgileri asla gösterilmez.',
    healthHint: 'Panelin bağlı olduğu temel hizmetler.',
    realtimeHint: 'Son bir saatteki gerçek zamanlı sinyaller.',
    performanceHint: 'Son bir saatin en yoğun uç noktaları.',
    requests: 'İstekler',
  },
  observability: {
    countersHint: 'Son olayları süzmek için bir metriğe tıklayın.',
    eventsHint: 'Son 100 olay, her 30 saniyede yenilenir.',
    metrics: 'Metrikler',
    events: 'Olaylar',
  },
};
