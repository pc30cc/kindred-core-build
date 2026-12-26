/**
 * Copy of an article's translation tab in the help center's editor
 * (docs/visitor-widget/P2D.md §9.2), mounted as `contentTranslationHelp` in
 * every locale. What it shares with the translations page is said there
 * (src/i18n/contentTranslation.ts).
 */
export const contentTranslationHelpEn = {
  article: 'Article',
  tab: 'Translations',
  intro: 'Visitors who read this article in another language get its translation at the same address. It does not count as another article.',
  saveFirst: 'Save the article first. Its translations are made from the saved text.',
  saveChangesFirst: 'The article has changes that are not saved yet. Save them first: translations are made from the saved text.',
  backToArticle: 'Back to the article',
  notPublished: 'This article is not published yet. Visitors read its translations once the article itself is published.',
  losesParts: 'This translation has a picture or a table, which this editor cannot show. If you change the text here, they are left out of the translation.',
  tooLong: 'The article’s text is too long. Shorten it.',
  gone: 'This article has no text to translate, or it can no longer be edited.',
  reviewParts: 'Mark all parts as reviewed',
  unpublishParts: 'Take back this language',
  discardParts: 'Delete drafts',
};

export type ContentTranslationHelpWords = typeof contentTranslationHelpEn;

export const contentTranslationHelpFa: ContentTranslationHelpWords = {
  article: 'مقاله',
  tab: 'ترجمه‌ها',
  intro: 'بازدیدکننده‌ای که مقاله را به زبان دیگری می‌خواند، ترجمه‌اش را در همین نشانی می‌بیند. ترجمه یک مقالهٔ جدا حساب نمی‌شود.',
  saveFirst: 'اول مقاله را ذخیره کنید. ترجمه از روی متن ذخیره‌شده انجام می‌شود.',
  saveChangesFirst: 'مقاله تغییرهای ذخیره‌نشده دارد. اول ذخیره‌شان کنید؛ ترجمه از روی متن ذخیره‌شده انجام می‌شود.',
  backToArticle: 'برگشت به مقاله',
  notPublished: 'این مقاله هنوز منتشر نشده است. بازدیدکننده ترجمه‌ها را بعد از انتشار خود مقاله می‌بیند.',
  losesParts: 'این ترجمه تصویر یا جدول دارد که این ویرایشگر نشان نمی‌دهد. اگر متن را این‌جا تغییر دهید، از ترجمه حذف می‌شوند.',
  tooLong: 'متن مقاله بیش از اندازه بلند است. کوتاهش کنید.',
  gone: 'این مقاله متنی برای ترجمه ندارد، یا دیگر قابل ویرایش نیست.',
  reviewParts: 'همهٔ بخش‌ها بازبینی شد',
  unpublishParts: 'خارج کردن این زبان از انتشار',
  discardParts: 'حذف پیش‌نویس‌ها',
};

export const contentTranslationHelpTr: ContentTranslationHelpWords = {
  article: 'Makale',
  tab: 'Çeviriler',
  intro: 'Bu makaleyi başka bir dilde okuyan ziyaretçiler çevirisini aynı adreste görür. Çeviri ayrı bir makale sayılmaz.',
  saveFirst: 'Önce makaleyi kaydedin. Çeviriler kaydedilmiş metinden yapılır.',
  saveChangesFirst: 'Makalede henüz kaydedilmemiş değişiklikler var. Önce onları kaydedin: çeviriler kaydedilmiş metinden yapılır.',
  backToArticle: 'Makaleye dön',
  notPublished: 'Bu makale henüz yayınlanmadı. Ziyaretçiler çevirilerini makalenin kendisi yayınlanınca okur.',
  losesParts: 'Bu çeviride bu düzenleyicinin gösteremediği bir resim veya tablo var. Metni burada değiştirirseniz çeviriden çıkarılırlar.',
  tooLong: 'Makalenin metni çok uzun. Kısaltın.',
  gone: 'Bu makalede çevrilecek metin yok veya makale artık düzenlenemiyor.',
  reviewParts: 'Tüm bölümleri incelendi olarak işaretle',
  unpublishParts: 'Bu dili yayından kaldır',
  discardParts: 'Taslakları sil',
};
