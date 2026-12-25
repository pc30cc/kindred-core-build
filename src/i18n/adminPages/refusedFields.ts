/**
 * What the Super Admin's forms say of a value the platform does not take, by
 * the server's codes (shared/platformFields.ts FIELD_PROBLEM_CODES). Mounted
 * as `adminPages.refusedFields` in every locale. Brand-neutral.
 */
export const adminRefusedFieldsEn = {
  named: '{{field}}: {{problem}}',
  problems: {
    invalid: 'This value is not accepted.',
    required: 'A value is needed here.',
    too_short: 'At least {{limit}} characters are needed.',
    too_long: 'At most {{limit}} characters are accepted.',
    too_small: 'The smallest value accepted is {{limit}}.',
    too_big: 'The largest value accepted is {{limit}}.',
    email: 'This is not an email address.',
    phone: 'This is not a phone number.',
    address: 'Write a full address, its beginning included, like https:// or wss://.',
    https_address: 'Write a full address that starts with https://.',
    web_address: 'Write a full address that starts with https:// or http://.',
    domain: 'Write a domain on its own, like example.com.',
    color: 'Write a colour as # and six digits, like #3B82F6.',
    tile_address: 'Write an https:// address that has {z}, {x} and {y}.',
    tile_placeholder: 'The address has a placeholder the map cannot fill.',
    zoom_order: 'The smallest zoom cannot be above the largest one.',
    threshold_order: 'The critical limit cannot be below the warning one.',
    version: 'Write a version in numbers and dots, like 1.4.0.',
    support_link: 'Write a link that starts with https://, mailto: or tel:.',
  },
  tooManyTests: 'Too many tests in a short time. Wait a minute and try again.',
};

export const adminRefusedFieldsFa: typeof adminRefusedFieldsEn = {
  named: '{{field}}: {{problem}}',
  problems: {
    invalid: 'این مقدار پذیرفته نیست.',
    required: 'این‌جا باید مقداری نوشته شود.',
    too_short: 'دست‌کم {{limit}} نویسه لازم است.',
    too_long: 'حداکثر {{limit}} نویسه پذیرفته می‌شود.',
    too_small: 'کمترین مقدار پذیرفته {{limit}} است.',
    too_big: 'بیشترین مقدار پذیرفته {{limit}} است.',
    email: 'این نشانی ایمیل نیست.',
    phone: 'این شمارهٔ تلفن نیست.',
    address: 'نشانی کامل را همراه با آغاز آن بنویسید، مانند \u2066https://\u2069 یا \u2066wss://\u2069.',
    https_address: 'نشانی کامل را بنویسید؛ با \u2066https://\u2069 شروع می‌شود.',
    web_address: 'نشانی کامل را بنویسید؛ با \u2066https://\u2069 یا \u2066http://\u2069 شروع می‌شود.',
    domain: 'فقط خود دامنه را بنویسید، مانند \u2066example.com\u2069.',
    color: 'رنگ را با # و شش رقم بنویسید، مانند \u2066#3B82F6\u2069.',
    tile_address: 'نشانی‌ای با \u2066https://\u2069 بنویسید که {z}، {x} و {y} داشته باشد.',
    tile_placeholder: 'این نشانی جای‌نگهداری دارد که نقشه نمی‌تواند پر کند.',
    zoom_order: 'کمترین بزرگ‌نمایی نمی‌تواند از بیشترین آن بیشتر باشد.',
    threshold_order: 'حد بحرانی نمی‌تواند از حد هشدار کمتر باشد.',
    version: 'نسخه را با عدد و نقطه بنویسید، مانند \u20661.4.0\u2069.',
    support_link: 'پیوندی بنویسید که با \u2066https://\u2069، \u2066mailto:\u2069 یا \u2066tel:\u2069 شروع شود.',
  },
  tooManyTests: 'در زمانی کوتاه آزمایش‌های زیادی انجام شد. یک دقیقه صبر کنید و دوباره امتحان کنید.',
};

export const adminRefusedFieldsTr: typeof adminRefusedFieldsEn = {
  named: '{{field}}: {{problem}}',
  problems: {
    invalid: 'Bu değer kabul edilmiyor.',
    required: 'Buraya bir değer yazılmalı.',
    too_short: 'En az {{limit}} karakter gerekiyor.',
    too_long: 'En fazla {{limit}} karakter kabul edilir.',
    too_small: 'Kabul edilen en küçük değer {{limit}}.',
    too_big: 'Kabul edilen en büyük değer {{limit}}.',
    email: 'Bu bir e-posta adresi değil.',
    phone: 'Bu bir telefon numarası değil.',
    address: 'Başlangıcıyla birlikte tam bir adres yazın, örneğin https:// veya wss://.',
    https_address: 'https:// ile başlayan tam bir adres yazın.',
    web_address: 'https:// veya http:// ile başlayan tam bir adres yazın.',
    domain: 'Yalnızca alan adını yazın, örneğin example.com.',
    color: 'Rengi # ve altı haneyle yazın, örneğin #3B82F6.',
    tile_address: '{z}, {x} ve {y} içeren bir https:// adresi yazın.',
    tile_placeholder: 'Adreste haritanın dolduramadığı bir yer tutucu var.',
    zoom_order: 'En küçük yakınlaştırma en büyüğünden yüksek olamaz.',
    threshold_order: 'Kritik sınır, uyarı sınırının altında olamaz.',
    version: 'Sürümü sayı ve noktalarla yazın, örneğin 1.4.0.',
    support_link: 'https://, mailto: veya tel: ile başlayan bir bağlantı yazın.',
  },
  tooManyTests: 'Kısa sürede çok fazla test yapıldı. Bir dakika bekleyip yeniden deneyin.',
};
