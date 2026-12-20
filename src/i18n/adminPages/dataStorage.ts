/**
 * New copy for the redesigned Super Admin pages of this group (2026-12).
 * Mounted as `adminPages.dataStorage` in every locale. Brand-neutral.
 */
export const adminDataStorageEn = {
  refresh: 'Refresh',
  edit: 'Edit',
  dryRun: 'Dry run',
  runNow: 'Run now',
  database: {
    description: 'Download, restore, purge and move the platform database, and schedule its backups.',
    downloads: 'Download a copy',
    downloadsDesc: 'A JSON file of the database you can keep or restore later.',
    restore: 'Restore from a file',
    restoreDesc: 'Writes the file’s rows back into this database.',
    danger: 'Danger zone',
    dangerDesc: 'These remove data for good. Each asks you to type DELETE first.',
  },
  backup: {
    actionsHint: 'Queued for the host agent; nothing runs in the browser.',
  },
  retention: {
    policies: 'Policies',
    protected: 'Protected',
    enabled: 'Enabled',
    archive: 'Archive',
  },
};
export const adminDataStorageFa: typeof adminDataStorageEn = {
  refresh: 'تازه‌سازی',
  edit: 'ویرایش',
  dryRun: 'اجرای آزمایشی',
  runNow: 'اجرا',
  database: {
    description: 'دانلود، بازیابی، پاک‌سازی و انتقال پایگاه دادهٔ پلتفرم و زمان‌بندی پشتیبان‌گیری آن.',
    downloads: 'دانلود نسخهٔ پشتیبان',
    downloadsDesc: 'فایل JSON پایگاه داده که می‌توانید نگه دارید یا بعداً بازیابی کنید.',
    restore: 'بازیابی از فایل',
    restoreDesc: 'ردیف‌های فایل را دوباره در همین پایگاه داده می‌نویسد.',
    danger: 'منطقهٔ خطر',
    dangerDesc: 'این کارها داده را برای همیشه پاک می‌کنند. هر کدام اول تایپ DELETE را می‌خواهد.',
  },
  backup: {
    actionsHint: 'در صف عامل سرور قرار می‌گیرد؛ چیزی در مرورگر اجرا نمی‌شود.',
  },
  retention: {
    policies: 'سیاست‌ها',
    protected: 'محافظت‌شده',
    enabled: 'فعال',
    archive: 'بایگانی',
  },
};
export const adminDataStorageTr: typeof adminDataStorageEn = {
  refresh: 'Yenile',
  edit: 'Düzenle',
  dryRun: 'Deneme çalıştırması',
  runNow: 'Şimdi çalıştır',
  database: {
    description: 'Platform veritabanını indirin, geri yükleyin, temizleyin, taşıyın ve yedeklerini planlayın.',
    downloads: 'Kopya indir',
    downloadsDesc: 'Saklayabileceğiniz veya daha sonra geri yükleyebileceğiniz bir JSON dosyası.',
    restore: 'Dosyadan geri yükle',
    restoreDesc: 'Dosyadaki satırları bu veritabanına geri yazar.',
    danger: 'Tehlikeli bölge',
    dangerDesc: 'Bunlar verileri kalıcı olarak siler. Her biri önce DELETE yazmanızı ister.',
  },
  backup: {
    actionsHint: 'Sunucu ajanının kuyruğuna alınır; tarayıcıda hiçbir şey çalışmaz.',
  },
  retention: {
    policies: 'Politikalar',
    protected: 'Korumalı',
    enabled: 'Etkin',
    archive: 'Arşiv',
  },
};
