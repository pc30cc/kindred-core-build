=== اتصال‌دهنده‌ی وب‌یار برای ووکامرس ===
Contributors: webyar
Tags: woocommerce, ai, chat, customer support, commerce
Requires at least: 6.0
Tested up to: 6.7
Requires PHP: 7.4
WC requires at least: 8.0
WC tested up to: 9.4
Stable tag: 1.3.0
License: GPLv2 or later
License URI: https://www.gnu.org/licenses/gpl-2.0.html

پل ارتباطی سبک و امن میان فروشگاه ووکامرس شما و دستیار هوش مصنوعی وب‌یار.

== توضیحات ==

این افزونه هیچ مدل هوش مصنوعی اجرا نمی‌کند، پرامپتی نمی‌سازد، embedding یا نمایه‌ی برداری تولید نمی‌کند و هیچ پردازش هوش مصنوعی در پس‌زمینه انجام نمی‌دهد. تمام این موارد روی زیرساخت خود وب‌یار اجرا می‌شوند. وظیفه‌ی این افزونه محدود و امن است:

* پاسخ‌دهی به درخواست‌های امضاشده و احرازهویت‌شده‌ی وب‌یار درباره‌ی محصولات، موجودی، سفارش‌ها و رهگیری مرسوله
* ارسال رویدادهای محدود تغییر محصول/سفارش به وب‌یار در پس‌زمینه، از طریق Action Scheduler خود ووکامرس
* اتصال به ورک‌اسپیس وب‌یار شما با یک فرآیند احرازهویت شبیه OAuth و تنها با یک کلیک (بدون نیاز به کپی/پیست کلید API)

فروشگاه و فرآیند پرداخت شما هرگز توسط وب‌یار کند نمی‌شود: نصب این افزونه هیچ درخواست شبکه‌ای هم‌زمان (synchronous) به بارگذاری صفحات معمولی اضافه نمی‌کند و فرآیند تسویه‌حساب هرگز منتظر وب‌یار نمی‌ماند. اگر وب‌یار در دسترس نباشد، فروشگاه شما دقیقاً مثل قبل کار می‌کند — سبد خرید، تسویه‌حساب، پرداخت و ثبت سفارش کاملاً بدون تأثیر باقی می‌مانند.

= پیش‌نیازها =

* PHP نسخه‌ی ۷.۴ به بالا
* وردپرس نسخه‌ی ۶.۰ به بالا
* ووکامرس نسخه‌ی ۸.۰ به بالا (فعال)
* سازگار با HPOS (ذخیره‌سازی سفارش با کارایی بالا) — هم با HPOS فعال و هم با ذخیره‌سازی سنتی مبتنی بر پست تست شده است

= امنیت =

* بدون کپی/پیست Consumer Key/Secret — اتصال از طریق فرآیند authorization-code شبیه OAuth همراه با PKCE انجام می‌شود
* تمام درخواست‌های ماشینی با HMAC-SHA256 امضا می‌شوند، همراه با محافظت در برابر تکرار درخواست (replay) و بازه‌ی زمانی محدود
* اطلاعات اتصال به‌صورت رمزنگاری‌شده ذخیره می‌شوند و هرگز از طریق REST بازگردانده، لاگ یا در HTML/JS جاسازی نمی‌شوند
* اطلاعات سفارش و مشتری هرگز بدون احراز هویت تأییدشده نمایش داده نمی‌شوند — صرفاً داشتن شماره‌ی سفارش کافی نیست

برای مستندات کامل معماری و امنیت، به پوشه‌ی docs/commerce/ در مخزن وب‌یار مراجعه کنید.

== نصب ==

۱. افزونه را نصب و فعال کنید.
۲. در وردپرس به بخش «ووکامرس ← وب‌یار» (یا آیتم منوی «وب‌یار») بروید.
۳. آدرس داشبورد وب‌یار خود را (مثلاً https://app.webyar.ai) وارد کرده و روی «اتصال به وب‌یار» کلیک کنید.
۴. وارد حساب کاربری خود شوید، ورک‌اسپیس مدنظر را انتخاب کنید و سطوح دسترسی را تأیید کنید.

== Changelog ==

= 1.3.0 =
* Customers can add a product to their cart from the chat. It is off until you turn it on in the plugin's settings and in WebYar.
* The price, the options and the stock are always your store's own, checked again at the moment of adding. The chat never places an order.
* On a product page, the chat knows which product the customer is looking at.

= 1.2.7 =
* Only products visitors can find in the store are sent: published, not hidden, not password-protected. After updating, press "Sync products" once to remove the others sent before.
* Prices are told with or without tax, the way your product pages show them.
* A connection belongs to the site address it was made at: a test copy of the store sends nothing, and a store that moved asks to be connected again.
* Orders are found and told by the number customers see when a plugin numbers your orders.
* The name of a custom shipping carrier is sent with its tracking number.
* A store installed in a folder of its domain (example.com/shop) can connect. If yours was connected before, connect it again once.
* A product with many variations is sent whole, and never holds up saving it or a checkout.
* A guest's phone number is recognised however it is written: 0912…, +98912… or in Persian digits.
* A new store shows the chat as soon as it is connected.
* A wrong server clock is named as such, instead of asking to connect the store again.
* An update never installs an older version.
* The admin pages are available in Turkish, and completely in Persian.

= 1.2.6 =
* Updates are signed with a new WebYar release key. Install this version once by hand; later updates arrive automatically.

= 1.2.5 =
* Updates install only when signed by the WebYar release key and matching its checksum.
* Only administrators can connect, disconnect or change the WebYar URL (https only).

= 1.2.4 =
* Format update notes in the WordPress plugin details window.

= 1.2.3 =
* The admin page follows the WordPress language (English or Persian).
* Shorter update notes and clearer messages in the admin.

= 1.2.2 =
* More reliable order lookup and safer plugin updates.

= 1.2.1 =
* Customer order details and tracking require verified access.

= 1.2.0 =
* Added automatic updates, product reviews, and signed customer sign-in for chat.

= 1.1.0 =
* Improved the connection settings page.

= 1.0.0 =
* First release of the WebYar store connection.

== Changelog fa_IR ==

= 1.3.0 =
* مشتری می‌تواند محصول را از داخل گفتگو به سبد خریدش اضافه کند. تا وقتی آن را در تنظیمات افزونه و در وب‌یار روشن نکنید، خاموش است.
* قیمت، گزینه‌ها و موجودی همیشه از خود فروشگاه خوانده می‌شود و هنگام افزودن دوباره بررسی می‌شود. گفتگو هیچ سفارشی ثبت نمی‌کند.
* در صفحه‌ی محصول، گفتگو می‌داند مشتری کدام محصول را می‌بیند.

= 1.2.7 =
* فقط محصولاتی فرستاده می‌شوند که بازدیدکننده در فروشگاه می‌بیند: منتشرشده، غیرپنهان و بدون رمز. پس از به‌روزرسانی یک بار «همگام‌سازی محصولات» را بزنید تا بقیه حذف شوند.
* قیمت‌ها با مالیات یا بدون آن گفته می‌شوند، همان‌طور که در صفحه‌ی محصول دیده می‌شوند.
* اتصال به آدرس همان سایتی تعلق دارد که در آن انجام شده است: نسخه‌ی آزمایشی فروشگاه چیزی نمی‌فرستد و فروشگاهی که جابه‌جا شده باید دوباره متصل شود.
* اگر افزونه‌ای سفارش‌ها را شماره‌گذاری می‌کند، سفارش با همان شماره‌ای که مشتری می‌بیند پیدا و گفته می‌شود.
* نام شرکت حمل دلخواه همراه شماره‌ی رهگیری فرستاده می‌شود.
* فروشگاهی که در یک پوشه‌ی دامنه نصب شده است (example.com/shop) هم متصل می‌شود. اگر پیش‌تر آن را وصل کرده بودید، یک بار دوباره وصل کنید.
* محصولی که متغیرهای زیادی دارد کامل فرستاده می‌شود و هرگز ذخیره‌ی محصول یا تسویه‌حساب را متوقف نمی‌کند.
* شماره‌ی تلفن مهمان به هر شکلی که نوشته شود شناخته می‌شود: ‎0912…‎، ‎+98912…‎ یا با ارقام فارسی.
* گفتگو در فروشگاه تازه بلافاصله پس از اتصال نمایش داده می‌شود.
* نادرست بودن ساعت سرور به همین نام گفته می‌شود، نه با درخواست اتصال دوباره.
* به‌روزرسانی هرگز نسخه‌ی قدیمی‌تر نصب نمی‌کند.
* صفحه‌های مدیریت به ترکی هم در دسترس‌اند و فارسی آن‌ها کامل شد.

= 1.2.6 =
* به‌روزرسانی‌ها با کلید امضای جدید وب‌یار امضا می‌شوند. این نسخه را یک بار دستی نصب کنید؛ به‌روزرسانی‌های بعدی خودکار می‌رسند.

= 1.2.5 =
* به‌روزرسانی فقط با امضای وب‌یار و تطابق چک‌سام نصب می‌شود.
* اتصال، قطع اتصال و تغییر آدرس وب‌یار (فقط https) فقط برای مدیر سایت ممکن است.

= 1.2.4 =
* نمایش خوانای تغییرات در پنجرهٔ جزئیات افزونه.

= 1.2.3 =
* صفحه مدیریت با زبان وردپرس فارسی یا انگلیسی نمایش داده می‌شود.
* یادداشت‌های به‌روزرسانی و پیام‌های مدیریت کوتاه‌تر و روشن‌تر شدند.

= 1.2.2 =
* جست‌وجوی سفارش و به‌روزرسانی افزونه مطمئن‌تر شد.

= 1.2.1 =
* نمایش سفارش و رهگیری فقط پس از تأیید دسترسی مشتری انجام می‌شود.

= 1.2.0 =
* به‌روزرسانی خودکار، نظرات محصول و شناسایی مشتری واردشده در گفتگو اضافه شد.

= 1.1.0 =
* صفحه تنظیمات اتصال بهبود یافت.

= 1.0.0 =
* نسخه نخست اتصال فروشگاه به وب‌یار.
