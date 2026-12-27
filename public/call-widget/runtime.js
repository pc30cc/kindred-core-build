/*!
 * Call Center Widget Runtime — independent from Chat Widget.
 * Mounts inside a Shadow DOM root. Idempotent.
 */
(function () {
  'use strict';
  if (window.CallCenterWidget && window.CallCenterWidget.__mounted__) return;

  // The Iran region's local kit (its "powered by" words) is shipped only
  // where that region is served. The RESPOK build (scripts/build/
  // widgetBrand.mjs) deletes every block between the `@iran-kit` markers and
  // sets this to false, so the minifier drops each `if (LOCAL_KIT ...)`
  // branch too: every use of what those blocks define sits in such a branch.
  var LOCAL_KIT = true;

  var STATES = {
    LOADING: 'loading',
    ONLINE: 'online_available',
    OFFLINE: 'offline',
    PRE_CALL: 'pre_call_form',
    QUEUE: 'queue_waiting',
    IN_CALL: 'in_call',
    ENDED: 'ended',
    CALLBACK: 'callback_form',
    ERROR: 'error',
  };

  /** The languages below, then this page's visitor languages (`bootstrap.i18n.languages`, pickLocale). */
  var BUILT_IN = ['en', 'fa', 'tr'];
  var locales = BUILT_IN;
  /** The visitor's pick of language (localStorage); l.js reads it too, to start that language early. */
  var LOCALE_KEY = 'ccw_locale';
  // Every language's strings, each a block opened by a `// @locale <id>`
  // line, the last closed by `// @locale-end`. The build
  // (scripts/call-widget-hash.js, scripts/build/runtimeLocales.mjs) also
  // ships runtime-core.js, this file without the blocks, and each block as
  // runtime-i18n-<id>.js, which adds its language to window.__ccw_i18n: a
  // built l.js runs the core with the visitor's language only (missingLocale,
  // and loadLocale when the visitor switches). This file (the operator
  // preview, the unhashed fallback, the raw l.js) keeps them all.
  var I18N = window.__ccw_i18n || (window.__ccw_i18n = {});
  var BUILT_IN_I18N = {
    // @locale en
    en: {
      talk_now: 'Talk now', callback: 'Callback', live_support: 'Live support', leave_details: 'Leave details', support: 'Support', required: 'Required',
      operators_available: 'Operators available', callback_desk: 'Callback desk', loading: 'Loading…', offline: 'Offline',
      leave_callback_request: 'Leave a callback request', offline_copy: 'Our team is offline right now, but we can call you back.', offline_title: 'We are offline', offline_message: 'Our team is offline right now. Please try again later.', request_callback: 'Request callback',
      live_now: 'Live now', talk_to_team: 'Talk to our team', online_copy: 'Start a secure voice or video call with the next available operator.',
      voice_call: 'Voice call', video_call: 'Video call', request_callback_instead: 'Request a callback',
      you_are_next: 'You are next', holding_place: 'Holding your place', queue_copy_many: 'Your request is in the live call queue. Keep this window open while we connect the operator.', queue_copy_next: 'We are ringing the next available operator now.',
      ringing_operator: 'Ringing an operator', waiting_time: 'Waiting time', mute_sound: 'Mute sound', unmute_sound: 'Unmute sound', 
      queue_position: 'Queue position', eta: 'ETA', tired_waiting: 'Tired of waiting? We can call you back instead.', cancel_call: 'Cancel call',
      call_accepted_connecting: 'Call accepted, connecting…', operator_joining: 'Operator joining…', operator_connected: 'Operator connected', operator_left: 'Operator left the call.', reconnecting_media: 'Reconnecting media…', media_disconnected: 'Media disconnected.', connecting_av: 'Connecting audio/video…',
      media_not_configured: 'Call accepted, media connection is not configured yet.', provider_not_configured: 'Call accepted, but the media server URL is not configured. Please request a callback.', provider_not_supported: 'Call accepted, but this provider has no in-browser client.', media_client_missing: 'Media client is not loaded. Call room is ready but the browser client is missing.', media_client_invalid: 'Media client loaded but is incompatible with this widget.', loading_media_client: 'Loading media client…', mic_denied: 'Microphone permission denied. Please allow access and try again.', camera_denied: 'Camera permission denied. Audio call continues without video.', room_failed: 'Failed to connect to the call room: {error}', token_expired: 'Your session expired. Please end and start a new call.',
      in_call: 'In call', connected_waiting: 'Connected, waiting', connecting: 'Connecting', recording_progress: 'Recording in progress', recording_may_start: 'Recording may start after the operator begins the call.', mute: 'Mute', unmute: 'Unmute', camera_off: 'Camera off', camera_on: 'Camera on', end: 'End',
      callback_scheduled: 'Callback scheduled', reach_out: 'Our team will reach out {when}.', asap: 'as soon as possible', video_callback: 'Video callback', phone_callback: 'Phone callback', reference: 'Reference', type: 'Type', done: 'Done', call_ended: 'Call ended.', unknown: 'unknown', back: 'Back',
      request_callback_title: 'Request a callback', callback_intro: 'Tell us how to reach you and our team calls you back.', callback_type: 'Callback type', phone: 'Phone', video: 'Video', department: 'Department', known_contact: 'Known contact', contact_saved: 'Contact details already saved', subject: 'Subject', full_name: 'Full name', email: 'Email', phone_field: 'Phone', contact_required_note: 'Email or phone is required so we can reach you.', message_min: 'Message (min {n} chars)', message_optional: 'Message (optional)', message_placeholder: 'Briefly describe what you need help with…', when_call: 'When should we call?', schedule: 'Schedule', priority: 'Priority', normal: 'Normal', urgent: 'Urgent', consent_required: 'I consent to this call being recorded for quality and security.', call_may_record: 'This call may be recorded for quality and security.', start_call: 'Start call', send_request: 'Send request',
      err_recording_required: 'Recording consent is required to continue.', err_recording_accept: 'Please accept the recording consent to start the call.', err_department: 'This department is not available for this call type. Please choose another department.', err_failed_start: 'Failed to start call.', err_wait_seconds: 'Please wait {n}s before sending another request.', err_contact_required: 'Please provide your email or phone so we can reach you.', err_email: 'Please enter a valid email address.', err_message_short: 'Please describe your request in at least {n} characters.', err_future_time: 'Please pick a valid future time.', err_too_fast: 'That was too fast. Please take a moment to fill in the form.', err_cooldown: 'You already requested a callback. Please wait {n}s before sending another.', err_rate_limited: 'Too many callback requests from your network. Please try again later.', err_callback_unavailable: 'Callback requests are currently unavailable.', err_failed: 'Failed.', err_try_again: 'Please try again.', err_media_unreachable: 'Could not reach the call media server. Please try again or contact support.', err_media_rtc_v1: 'The call media server does not support this client. Please ask the site owner to update it.',
      queue_wait_announce: 'You are in the waiting queue. Please wait, we will connect you.',
      tap_to_hear: 'Tap to enable sound',
      operator_muted: 'Operator is muted', operator_label: 'Operator',
      call_duration: 'Duration',
      transferring_call: 'Transferring to another operator…',
      rate_call_title: 'How was your call?',
      rate_call_sub: 'Your feedback helps our team improve.',
      rate_comment_ph: 'Add a comment (optional)',
      rate_submit: 'Submit rating',
      rate_skip: 'Skip',
      rate_thanks: 'Thank you for your feedback!',
      open_widget: 'Open the call widget', close: 'Close', launcher_pill: 'Call support', launcher_tab: 'Call us', queue_place_short: '#{n} in line', queue_next_short: 'Next',
      restore_call: 'Open the call', call_elsewhere: 'Your call is open in another tab', end_call: 'End call', video_minimized: 'Video call, minimized', minimize: 'Minimize', widget_language: 'Widget language', channel_voice: 'Voice',
      voice_tile_sub: 'Uses your microphone', video_tile_sub: 'Camera and microphone', edit: 'Edit', permission_note: 'Your browser will ask to use the camera and microphone.', you: 'You', eta_value_minutes: '~{n} minutes',
      eta_value_under_min: 'Under 1 minute', recording_short: 'Rec', quality_excellent: 'Excellent connection', quality_good: 'Good connection', quality_poor: 'Poor connection', quality_lost: 'Connection lost',
      transfer_hold: 'Please stay on the line.', mic_denied_title: 'Microphone permission denied', mic_denied_body: 'Please allow access and try again.', mic_denied_how: 'Click the lock next to the site address and turn the microphone on.', microphone: 'Microphone', retry: 'Try again',
      rtc_unsupported: 'Calls can\'t connect right now', rating: 'Rating', error_callback_hint: 'Leave a callback request and our team will call you as soon as possible.', step_of: 'Step {n} of {total}', asap_option: 'As soon as possible', today: 'Today',
      tomorrow: 'Tomorrow', continue: 'Continue', change: 'Change', at_time: 'at {time}', time: 'Time', copy_code: 'Copy code',
      summary_phone: 'Phone', summary_video: 'Video', no_operator_now: 'No operator available right now', copied: 'Copied',
      powered_by: 'Powered by {brand}'
    },
    // @locale fa
    fa: {
      talk_now: 'همین حالا تماس بگیرید', callback: 'درخواست تماس', live_support: 'پشتیبانی آنلاین', leave_details: 'ثبت اطلاعات', support: 'پشتیبانی', required: 'الزامی',
      operators_available: 'اپراتورها آماده‌اند', callback_desk: 'میز درخواست تماس', loading: 'در حال بارگذاری…', offline: 'آفلاین',
      leave_callback_request: 'درخواست تماس ثبت کنید', offline_copy: 'تیم ما الان آفلاین است، اما می‌توانیم با شما تماس بگیریم.', offline_title: 'در حال حاضر آفلاین هستیم', offline_message: 'تیم ما الان آفلاین است. لطفاً بعداً دوباره تلاش کنید.', request_callback: 'درخواست تماس',
      live_now: 'آنلاین', talk_to_team: 'با تیم ما صحبت کنید', online_copy: 'یک تماس صوتی یا تصویری امن را با اولین اپراتور آزاد شروع کنید.',
      voice_call: 'تماس صوتی', video_call: 'تماس تصویری', request_callback_instead: 'درخواست تماس',
      you_are_next: 'نفر بعدی شما هستید', holding_place: 'جای شما محفوظ است', queue_copy_many: 'درخواست شما در صف تماس زنده است. این پنجره را باز نگه دارید تا اپراتور متصل شود.', queue_copy_next: 'در حال زنگ زدن به اولین اپراتور آزاد هستیم.',
      ringing_operator: 'در حال زنگ زدن به اپراتور', waiting_time: 'زمان انتظار', mute_sound: 'بی‌صدا کردن زنگ', unmute_sound: 'فعال کردن صدا', 
      queue_position: 'جایگاه در صف', eta: 'زمان تقریبی', tired_waiting: 'از انتظار خسته شدید؟ می‌توانیم با شما تماس بگیریم.', cancel_call: 'لغو تماس',
      call_accepted_connecting: 'تماس پذیرفته شد، در حال اتصال…', operator_joining: 'اپراتور در حال ورود است…', operator_connected: 'اپراتور متصل شد', operator_left: 'اپراتور تماس را ترک کرد.', reconnecting_media: 'در حال اتصال مجدد رسانه…', media_disconnected: 'ارتباط رسانه قطع شد.', connecting_av: 'در حال اتصال صدا/تصویر…',
      media_not_configured: 'تماس پذیرفته شد، اما اتصال رسانه هنوز تنظیم نشده است.', provider_not_configured: 'تماس پذیرفته شد، اما آدرس سرور رسانه تنظیم نشده است. لطفاً درخواست تماس ثبت کنید.', provider_not_supported: 'تماس پذیرفته شد، اما این ارائه‌دهنده کلاینت مرورگری ندارد.', media_client_missing: 'کلاینت رسانه بارگذاری نشده است. اتاق تماس آماده است اما کلاینت مرورگر موجود نیست.', media_client_invalid: 'کلاینت رسانه بارگذاری شده با این ویجت سازگار نیست.', loading_media_client: 'در حال بارگذاری کلاینت رسانه…', mic_denied: 'دسترسی میکروفون رد شد. لطفاً اجازه دسترسی بدهید و دوباره تلاش کنید.', camera_denied: 'دسترسی دوربین رد شد. تماس صوتی بدون تصویر ادامه دارد.', room_failed: 'اتصال به اتاق تماس ناموفق بود: {error}', token_expired: 'جلسه شما منقضی شد. لطفاً تماس را پایان دهید و دوباره شروع کنید.',
      in_call: 'در تماس', connected_waiting: 'متصل، در انتظار اپراتور', connecting: 'در حال اتصال', recording_progress: 'ضبط در حال انجام است', recording_may_start: 'ممکن است ضبط پس از شروع تماس توسط اپراتور آغاز شود.', mute: 'بی‌صدا', unmute: 'صدا', camera_off: 'خاموش کردن دوربین', camera_on: 'روشن کردن دوربین', end: 'پایان',
      callback_scheduled: 'درخواست تماس ثبت شد', reach_out: 'تیم ما {when} با شما تماس می‌گیرد.', asap: 'در اولین فرصت', video_callback: 'تماس تصویری', phone_callback: 'تماس تلفنی', reference: 'کد پیگیری', type: 'نوع', done: 'تمام', call_ended: 'تماس پایان یافت.', unknown: 'نامشخص', back: 'بازگشت',
      request_callback_title: 'درخواست تماس', callback_intro: 'راه ارتباطی را وارد کنید؛ تیم ما با شما تماس می‌گیرد.', callback_type: 'نوع تماس', phone: 'تلفنی', video: 'تصویری', department: 'دپارتمان', known_contact: 'مخاطب شناخته‌شده', contact_saved: 'اطلاعات تماس قبلاً ذخیره شده است', subject: 'موضوع', full_name: 'نام کامل', email: 'ایمیل', phone_field: 'تلفن', contact_required_note: 'ایمیل یا تلفن برای تماس با شما الزامی است.', message_min: 'پیام (حداقل {n} کاراکتر)', message_optional: 'پیام (اختیاری)', message_placeholder: 'کوتاه توضیح دهید چه کمکی نیاز دارید…', when_call: 'چه زمانی تماس بگیریم؟', schedule: 'زمان‌بندی', priority: 'اولویت', normal: 'عادی', urgent: 'فوری', consent_required: 'رضایت می‌دهم این تماس برای کیفیت و امنیت ضبط شود.', call_may_record: 'ممکن است این تماس برای کیفیت و امنیت ضبط شود.', start_call: 'شروع تماس', send_request: 'ارسال درخواست',
      err_recording_required: 'برای ادامه، رضایت ضبط تماس الزامی است.', err_recording_accept: 'برای شروع تماس لطفاً رضایت ضبط را تأیید کنید.', err_department: 'این دپارتمان برای این نوع تماس در دسترس نیست. لطفاً دپارتمان دیگری انتخاب کنید.', err_failed_start: 'شروع تماس ناموفق بود.', err_wait_seconds: 'لطفاً {n} ثانیه قبل از ارسال درخواست بعدی صبر کنید.', err_contact_required: 'لطفاً ایمیل یا تلفن خود را وارد کنید تا بتوانیم با شما تماس بگیریم.', err_email: 'لطفاً یک ایمیل معتبر وارد کنید.', err_message_short: 'لطفاً درخواست خود را حداقل در {n} کاراکتر توضیح دهید.', err_future_time: 'لطفاً یک زمان معتبر در آینده انتخاب کنید.', err_too_fast: 'خیلی سریع بود. لطفاً کمی برای تکمیل فرم زمان بگذارید.', err_cooldown: 'قبلاً درخواست تماس ثبت کرده‌اید. لطفاً {n} ثانیه صبر کنید.', err_rate_limited: 'درخواست‌های زیادی از شبکه شما ارسال شده است. بعداً دوباره تلاش کنید.', err_callback_unavailable: 'درخواست تماس در حال حاضر در دسترس نیست.', err_failed: 'ناموفق بود.', err_try_again: 'لطفاً دوباره تلاش کنید.', err_media_unreachable: 'دسترسی به سرور رسانه تماس ممکن نشد. لطفاً دوباره تلاش کنید یا با پشتیبانی تماس بگیرید.', err_media_rtc_v1: 'سرور رسانه تماس از این کلاینت پشتیبانی نمی‌کند. لطفاً از مدیر سایت بخواهید آن را به‌روز کند.',
      queue_wait_announce: 'شما در صف انتظار هستید. لطفاً صبر کنید، شما را به اپراتور متصل می‌کنیم.',
      tap_to_hear: 'برای شنیدن صدا کلیک کنید',
      operator_muted: 'میکروفون اپراتور خاموش است', operator_label: 'اپراتور',
      call_duration: 'مدت مکالمه',
      transferring_call: 'در حال انتقال به اپراتور دیگر…',
      rate_call_title: 'تماس چطور بود؟',
      rate_call_sub: 'نظر شما به بهبود تیم ما کمک می‌کند.',
      rate_comment_ph: 'افزودن نظر (اختیاری)',
      rate_submit: 'ثبت امتیاز',
      rate_skip: 'رد کردن',
      rate_thanks: 'از بازخورد شما متشکریم!',
      open_widget: 'باز کردن ویجت تماس', close: 'بستن', launcher_pill: 'تماس با پشتیبانی', launcher_tab: 'تماس با ما', queue_place_short: 'نفر {n} صف', queue_next_short: 'نفر بعدی',
      restore_call: 'باز کردن تماس', call_elsewhere: 'تماس شما در زبانه‌ای دیگر باز است', end_call: 'پایان تماس', video_minimized: 'تماس تصویری کوچک‌شده', minimize: 'کوچک کردن', widget_language: 'زبان ویجت', channel_voice: 'صوتی',
      voice_tile_sub: 'با میکروفون مرورگر', video_tile_sub: 'با دوربین و میکروفون', edit: 'ویرایش', permission_note: 'مرورگر برای دوربین و میکروفون از شما اجازه می‌خواهد.', you: 'شما', eta_value_minutes: 'حدود {n} دقیقه',
      eta_value_under_min: 'کمتر از ۱ دقیقه', recording_short: 'ضبط', quality_excellent: 'کیفیت اتصال عالی است', quality_good: 'کیفیت اتصال خوب است', quality_poor: 'کیفیت اتصال ضعیف است', quality_lost: 'اتصال قطع شده است',
      transfer_hold: 'لطفاً پشت خط بمانید.', mic_denied_title: 'دسترسی میکروفون رد شد', mic_denied_body: 'لطفاً اجازه دسترسی بدهید و دوباره تلاش کنید.', mic_denied_how: 'روی نماد قفل کنار آدرس سایت بزنید و میکروفون را روشن کنید.', microphone: 'میکروفون', retry: 'تلاش دوباره',
      rtc_unsupported: 'فعلاً امکان برقراری تماس نیست', rating: 'امتیاز', error_callback_hint: 'درخواست تماس بگذارید تا تیم ما در اولین فرصت با شما تماس بگیرد.', step_of: 'قدم {n} از {total}', asap_option: 'در اولین فرصت', today: 'امروز',
      tomorrow: 'فردا', continue: 'ادامه', change: 'تغییر', at_time: 'ساعت {time}', time: 'زمان', copy_code: 'کپی کد',
      summary_phone: 'تماس تلفنی', summary_video: 'تماس تصویری', no_operator_now: 'فعلاً اپراتوری در دسترس نیست', copied: 'کپی شد',
      powered_by: 'قدرت گرفته از {brand}'
    },
    // @locale tr
    tr: {
      talk_now: 'Şimdi konuş', callback: 'Geri arama', live_support: 'Canlı destek', leave_details: 'Bilgilerini bırak', support: 'Destek', required: 'Zorunlu',
      operators_available: 'Operatörler müsait', callback_desk: 'Geri arama masası', loading: 'Yükleniyor…', offline: 'Çevrimdışı',
      leave_callback_request: 'Geri arama isteği bırakın', offline_copy: 'Ekibimiz şu anda çevrimdışı, ancak sizi geri arayabiliriz.', offline_title: 'Şu anda çevrimdışıyız', offline_message: 'Ekibimiz şu anda çevrimdışı. Lütfen daha sonra tekrar deneyin.', request_callback: 'Geri arama iste',
      live_now: 'Canlı', talk_to_team: 'Ekibimizle konuşun', online_copy: 'İlk uygun operatörle güvenli sesli veya görüntülü arama başlatın.',
      voice_call: 'Sesli arama', video_call: 'Görüntülü arama', request_callback_instead: 'Geri arama iste',
      you_are_next: 'Sıradaki sizsiniz', holding_place: 'Yeriniz korunuyor', queue_copy_many: 'İsteğiniz canlı arama kuyruğunda. Operatöre bağlanırken bu pencereyi açık tutun.', queue_copy_next: 'Şimdi ilk uygun operatörü arıyoruz.',
      ringing_operator: 'Operatör aranıyor', waiting_time: 'Bekleme süresi', mute_sound: 'Sesi kapat', unmute_sound: 'Sesi aç', 
      queue_position: 'Kuyruk sırası', eta: 'Tahmini', tired_waiting: 'Beklemekten sıkıldınız mı? Sizi geri arayabiliriz.', cancel_call: 'Aramayı iptal et',
      call_accepted_connecting: 'Arama kabul edildi, bağlanıyor…', operator_joining: 'Operatör katılıyor…', operator_connected: 'Operatör bağlandı', operator_left: 'Operatör aramadan ayrıldı.', reconnecting_media: 'Medya yeniden bağlanıyor…', media_disconnected: 'Medya bağlantısı koptu.', connecting_av: 'Ses/video bağlanıyor…',
      media_not_configured: 'Arama kabul edildi, medya bağlantısı henüz yapılandırılmamış.', provider_not_configured: 'Arama kabul edildi, ancak medya sunucusu URL’si yapılandırılmamış. Lütfen geri arama isteyin.', provider_not_supported: 'Arama kabul edildi, ancak bu sağlayıcının tarayıcı istemcisi yok.', media_client_missing: 'Medya istemcisi yüklenmedi. Arama odası hazır ancak tarayıcı istemcisi eksik.', media_client_invalid: 'Yüklenen medya istemcisi bu widget ile uyumlu değil.', loading_media_client: 'Medya istemcisi yükleniyor…', mic_denied: 'Mikrofon izni reddedildi. Lütfen izin verip tekrar deneyin.', camera_denied: 'Kamera izni reddedildi. Sesli arama video olmadan devam eder.', room_failed: 'Arama odasına bağlanılamadı: {error}', token_expired: 'Oturumunuz sona erdi. Lütfen aramayı bitirip yeniden başlatın.',
      in_call: 'Aramada', connected_waiting: 'Bağlandı, bekleniyor', connecting: 'Bağlanıyor', recording_progress: 'Kayıt devam ediyor', recording_may_start: 'Kayıt, operatör aramayı başlattıktan sonra başlayabilir.', mute: 'Sessize al', unmute: 'Sesi aç', camera_off: 'Kamerayı kapat', camera_on: 'Kamerayı aç', end: 'Bitir',
      callback_scheduled: 'Geri arama planlandı', reach_out: 'Ekibimiz {when} size ulaşacak.', asap: 'en kısa sürede', video_callback: 'Görüntülü geri arama', phone_callback: 'Telefonla geri arama', reference: 'Referans', type: 'Tür', done: 'Tamam', call_ended: 'Arama sona erdi.', unknown: 'bilinmiyor', back: 'Geri',
      request_callback_title: 'Geri arama iste', callback_intro: 'Size nasıl ulaşacağımızı yazın; ekibimiz sizi geri arar.', callback_type: 'Geri arama türü', phone: 'Telefon', video: 'Video', department: 'Departman', known_contact: 'Bilinen kişi', contact_saved: 'İletişim bilgileri kayıtlı', subject: 'Konu', full_name: 'Ad soyad', email: 'E-posta', phone_field: 'Telefon', contact_required_note: 'Size ulaşabilmemiz için e-posta veya telefon gerekir.', message_min: 'Mesaj (en az {n} karakter)', message_optional: 'Mesaj (isteğe bağlı)', message_placeholder: 'Neye ihtiyacınız olduğunu kısaca yazın…', when_call: 'Ne zaman arayalım?', schedule: 'Planla', priority: 'Öncelik', normal: 'Normal', urgent: 'Acil', consent_required: 'Bu aramanın kalite ve güvenlik için kaydedilmesine izin veriyorum.', call_may_record: 'Bu arama kalite ve güvenlik için kaydedilebilir.', start_call: 'Aramayı başlat', send_request: 'İstek gönder',
      err_recording_required: 'Devam etmek için kayıt onayı gereklidir.', err_recording_accept: 'Aramayı başlatmak için lütfen kayıt onayını kabul edin.', err_department: 'Bu departman bu arama türü için uygun değil. Lütfen başka bir departman seçin.', err_failed_start: 'Arama başlatılamadı.', err_wait_seconds: 'Yeni istek göndermeden önce lütfen {n} sn bekleyin.', err_contact_required: 'Size ulaşabilmemiz için lütfen e-posta veya telefon girin.', err_email: 'Lütfen geçerli bir e-posta adresi girin.', err_message_short: 'Lütfen isteğinizi en az {n} karakterle açıklayın.', err_future_time: 'Lütfen gelecekte geçerli bir zaman seçin.', err_too_fast: 'Çok hızlı oldu. Lütfen formu doldurmak için biraz zaman ayırın.', err_cooldown: 'Zaten bir geri arama istediniz. Lütfen {n} sn bekleyin.', err_rate_limited: 'Ağınızdan çok fazla geri arama isteği geldi. Lütfen daha sonra deneyin.', err_callback_unavailable: 'Geri arama istekleri şu anda kullanılamıyor.', err_failed: 'Başarısız.', err_try_again: 'Lütfen tekrar deneyin.', err_media_unreachable: 'Arama medya sunucusuna ulaşılamadı. Lütfen tekrar deneyin veya destekle iletişime geçin.', err_media_rtc_v1: 'Arama medya sunucusu bu istemciyi desteklemiyor. Lütfen site sahibinden güncellemesini isteyin.',
      queue_wait_announce: 'Bekleme kuyruğundasınız. Lütfen bekleyin, sizi bir operatöre bağlayacağız.',
      tap_to_hear: 'Sesi açmak için dokunun',
      operator_muted: 'Operatör sessizde', operator_label: 'Operatör',
      call_duration: 'Süre',
      transferring_call: 'Başka bir operatöre aktarılıyor…',
      rate_call_title: 'Arama nasıldı?',
      rate_call_sub: 'Geri bildiriminiz ekibimizin gelişmesine yardımcı olur.',
      rate_comment_ph: 'Yorum ekle (isteğe bağlı)',
      rate_submit: 'Puanı gönder',
      rate_skip: 'Atla',
      rate_thanks: 'Geri bildiriminiz için teşekkürler!',
      open_widget: 'Arama widget\'ını aç', close: 'Kapat', launcher_pill: 'Desteği ara', launcher_tab: 'Bizi arayın', queue_place_short: 'Sırada #{n}', queue_next_short: 'Sıradaki',
      restore_call: 'Aramayı aç', call_elsewhere: 'Aramanız başka bir sekmede açık', end_call: 'Aramayı bitir', video_minimized: 'Görüntülü arama, küçültüldü', minimize: 'Küçült', widget_language: 'Widget dili', channel_voice: 'Sesli',
      voice_tile_sub: 'Mikrofonunuzu kullanır', video_tile_sub: 'Kamera ve mikrofon', edit: 'Düzenle', permission_note: 'Tarayıcınız kamera ve mikrofonu kullanmak için izin isteyecek.', you: 'Siz', eta_value_minutes: '~{n} dakika',
      eta_value_under_min: '1 dakikadan az', recording_short: 'Kayıt', quality_excellent: 'Bağlantı mükemmel', quality_good: 'Bağlantı iyi', quality_poor: 'Bağlantı zayıf', quality_lost: 'Bağlantı koptu',
      transfer_hold: 'Lütfen hatta kalın.', mic_denied_title: 'Mikrofon izni reddedildi', mic_denied_body: 'Lütfen izin verip tekrar deneyin.', mic_denied_how: 'Site adresinin yanındaki kilide tıklayın ve mikrofonu açın.', microphone: 'Mikrofon', retry: 'Tekrar dene',
      rtc_unsupported: 'Arama şu anda bağlanamıyor', rating: 'Puan', error_callback_hint: 'Geri arama isteği bırakın, ekibimiz sizi en kısa sürede arasın.', step_of: 'Adım {n} / {total}', asap_option: 'En kısa sürede', today: 'Bugün',
      tomorrow: 'Yarın', continue: 'Devam', change: 'Değiştir', at_time: 'saat {time}', time: 'Saat', copy_code: 'Kodu kopyala',
      summary_phone: 'Telefon', summary_video: 'Görüntülü', no_operator_now: 'Şu anda müsait operatör yok', copied: 'Kopyalandı',
      powered_by: '{brand} tarafından desteklenmektedir'
    },
    // @locale-end
  };
  for (var builtIn in BUILT_IN_I18N) I18N[builtIn] = BUILT_IN_I18N[builtIn];
  function packText(locale, key) { return (I18N[locale] || {})[key]; }
  /** A string in `locale`, else in English, else its key (a core whose language did not load). */
  function i18nText(locale, key) {
    return packText(locale, key) || (I18N.en && I18N.en[key]) || key;
  }


  /**
   * CC-2H Phase 6 — Strip access_token query params and JWT-shaped
   * blobs from any string before it reaches the UI or console.log.
   */
  function sanitize(s) {
    if (s == null) return s;
    var str = String(s);
    str = str.replace(/access_token=[^&\s"']+/gi, 'access_token=[redacted]');
    str = str.replace(/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, '[redacted-token]');
    return str;
  }

  /* @iran-kit:begin */
  /**
   * The platform the "powered by" line credits in the Iran region's edition —
   * and whenever the bootstrap names no edition (an older backend): exactly
   * the words it always showed.
   */
  var LOCAL_POWERED_BY_BRAND = { en: 'Web Yar', fa: 'وب‌یار', tr: 'Web Yar' };
  /* @iran-kit:end */

  /** The widget's language for a tag: its own id, else one of the same language (never Simplified for Traditional Chinese). */
  function normalizeLocale(tag) {
    tag = String(tag || '').toLowerCase();
    return locales.filter(function (id) { return id.toLowerCase() === tag; })[0] ||
      (!/^zh-(hant|tw|hk|mo)/.test(tag) && locales.filter(function (id) { return id.slice(0, 2) === tag.slice(0, 2); })[0]) || null;
  }

  /** `{name}` placeholders; `fa`: a number is written in Persian digits (E16). */
  function formatText(text, vars, fa) {
    text = String(text == null ? '' : text);
    vars = vars || {};
    Object.keys(vars).forEach(function (k) {
      var v = String(vars[k]);
      if (fa && typeof vars[k] === 'number') v = v.replace(/\d/g, function (d) { return String.fromCharCode(1776 + +d); });
      // A function, so a `$&` or `$1` in the value (a name, a workspace's
      // text) is written as it is, never read as a replacement pattern.
      text = text.replace(new RegExp('\\{' + k + '\\}', 'g'), function () { return v; });
    });
    return text;
  }

  // The page sent with a call or a callback: no fragment and no credential
  // or contact detail in its query, the same rule as the server's
  // (shared/pageUrlPrivacy.ts; src/test/widget/pageUrlPrivacy.test.ts keeps
  // the lists equal). The server strips them again before storing.
  var SENSITIVE_QS = ['token','access_token','refresh_token','id_token','code','otp','password','session','auth','key','secret','api_key','apikey','sig','signature','jwt','email','phone','mobile'];
  var SENSITIVE_QS_TAIL = /(^|[_-])(token|secret|password|passwd|pwd|apikey|jwt)$/;
  /** The page the widget is on: its title and whether it is shown; its markup is the presentation's alone. */
  var page = window.document;
  function cleanPageUrl() {
    try {
      var u = new URL(String(location.href));
      u.hash = '';
      var query = u.searchParams, drop = [];
      query.forEach(function (_v, k) {
        // `resetToken` ends in a word as `reset_token` does.
        if (SENSITIVE_QS.indexOf(k.toLowerCase()) !== -1 || SENSITIVE_QS_TAIL.test(k.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase())) drop.push(k);
      });
      drop.forEach(function (k) { query.delete(k); });
      return u.toString();
    } catch (_) { return null; }
  }

  function noop() {}

  /** `fn` on each of the page's `types` (gestures: what the browser lets a sound start with). */
  function onGesture(types, fn) {
    types.forEach(function (t) { window.addEventListener(t, fn, { capture: true, passive: true }); });
  }

  // The server's own rule for an e-mail (zod's `.email()`): it refuses the
  // whole request for one that fails it, so such an address stops at the form.
  var EMAIL = /^(?!\.)(?!.*\.\.)[A-Z0-9_'+\-.]*[A-Z0-9_+-]@([A-Z0-9][A-Z0-9-]*\.)+[A-Z]{2,}$/i;
  function badEmail(v) { return !!v && !EMAIL.test(v); }

  /**
   * CC-2H Phase 5 — Why the room refused the visitor, from LiveKit's words:
   * the connect status and the key of the widget's own sentence (I18N), so
   * it reads in the visitor's language. The raw text is never shown.
   */
  function connectFailure(raw) {
    var s = sanitize(raw).toLowerCase();
    if (/expired|unauthorized|invalid token/.test(s)) return ['token_expired'];
    if (/rtc\/v1|v1 rtc/.test(s)) return ['rtc_v1_unsupported', 'err_media_rtc_v1'];
    return ['room_connect_failed', /404/.test(s) && /validate/.test(s) ? 'err_media_rtc_v1'
      : /connection refused|1006/.test(s) ? 'err_media_unreachable' : 'err_try_again'];
  }

  // ── Visitor-side ringback (on-hold) audio ────────────────────────────
  var Ringback = (function () {
    var ctx = null, timer = null, holdTimer = null, speakTimer = null, announceDelayTimer = null, active = false, audioEl = null, announceAudioEl = null, mode = 'off', lastCfg = null, needsGesture = false, unlockHandlersInstalled = false, muted = false;
    try { muted = window.sessionStorage.getItem('ccw_ringback_muted') === '1'; } catch (_) {}
    var phase = 'hold';
    var locale = 'en';
    var announceText = '';
    var queuePosition = null;
    var lastSpeakAt = 0, pendingVoiceRetry = null, holdNodes = [];
    /** A language's tag for speech; a pack's own without its numbering (`ar-u-nu-latn`). */
    function langTag(loc) { return (packText(loc, '_intl') || { fa: 'fa-IR', tr: 'tr-TR' }[loc] || 'en-US').split('-u-')[0]; }
    function ensure() {
      try {
        var C = window.AudioContext || window.webkitAudioContext;
        if (!C) return null;
        if (!ctx) ctx = new C();
        return ctx;
      } catch (_) { return null; }
    }
    function installUnlockHandlers() {
      if (unlockHandlersInstalled) return;
      unlockHandlersInstalled = true;
      onGesture(['pointerdown', 'touchstart', 'keydown'], function () {
        // Only what the browser holds back: a sound that plays goes on as it is.
        if (!active || !needsGesture) return;
        try { Ringback.startFromGesture(lastCfg || {}); } catch (_) {}
      });
    }
    /** The browser wants a gesture before it plays: the next one starts the sound. */
    function blocked() { needsGesture = true; installUnlockHandlers(); }
    /** Did play() fail for want of a gesture? Any other name: the file itself does not play. */
    function denied(err) { return /^(NotAllowedError)?$/i.test((err && err.name) || ''); }
    function hush() { try { window.speechSynthesis.cancel(); } catch (_) {} }
    function pause(el) { try { el.pause(); } catch (_) {} }
    /** iOS takes no volume from a page: muted is the element's own `muted`. */
    function setVolume() { try { audioEl.muted = muted; audioEl.volume = phase === 'ring' ? 0.62 : 0.38; } catch (_) {} }
    function unlock() {
      var c = ensure();
      if (!c) return null;
      try {
        if (c.state === 'suspended' && c.resume) {
          var rp = c.resume();
          if (rp && rp.then) rp.then(function () { needsGesture = false; startPhase(); }).catch(blocked);
        }
        // A near-silent oscillator is more reliable than a zero-length buffer
        // on mobile Safari for preserving the user-activation audio unlock.
        var osc = c.createOscillator();
        var g = c.createGain();
        g.gain.setValueAtTime(0.00001, c.currentTime);
        osc.connect(g).connect(c.destination);
        osc.start(c.currentTime);
        osc.stop(c.currentTime + 0.03);
      } catch (_) { blocked(); }
      return c;
    }
    function trackNode(n) {
      holdNodes.push(n);
      try { n.addEventListener('ended', function () {
        var i = holdNodes.indexOf(n);
        if (i >= 0) holdNodes.splice(i, 1);
      }); } catch (_) {}
    }
    function stopHoldNodes() {
      var nodes = holdNodes.slice();
      holdNodes = [];
      nodes.forEach(function (n) { try { n.stop(0); } catch (_) {} });
    }
    /** One note into `out`: up to `peak` in `up` s, held until `down` when given, silent at `end`; `tail` later it stops. */
    function note(out, type, f, at, peak, up, down, end, tail) {
      var osc = ctx.createOscillator();
      var g = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(f, at);
      g.gain.setValueAtTime(0.0001, at);
      g.gain.exponentialRampToValueAtTime(peak, at + up);
      if (down) g.gain.setValueAtTime(peak, at + down);
      g.gain.exponentialRampToValueAtTime(0.0001, at + end);
      osc.connect(g).connect(out);
      osc.start(at);
      osc.stop(at + end + tail);
      return osc;
    }
    function ringOnce() {
      var c = ensure(); if (!c || !active || mode !== 'tone' || muted) return;
      if (c.state && c.state !== 'running') {
        blocked();
        try {
          var p = c.resume && c.resume();
          if (p && p.then) p.then(function () { if (active) { needsGesture = false; ringOnce(); } }).catch(function () { needsGesture = true; });
        } catch (_) {}
        return;
      }
      needsGesture = false;
      try {
        var t0 = c.currentTime + 0.015;
        [0, 0.72].forEach(function (at) {
          note(c.destination, 'sine', 440, t0 + at, 0.22, 0.035, 0.52, 0.58, 0.04);
          note(c.destination, 'triangle', 480, t0 + at, 0.22, 0.035, 0.52, 0.58, 0.04);
        });
      } catch (_) { blocked(); }
    }
    function holdMusicLoop() {
      var c = ensure(); if (!c || !active || mode !== 'tone' || muted) return;
      if (c.state && c.state !== 'running') {
        blocked();
        try { var p = c.resume && c.resume(); if (p && p.then) p.then(function () { needsGesture = false; }).catch(function () {}); } catch (_) {}
        return;
      }
      try {
        var t0 = c.currentTime + 0.04;
        var master = c.createGain();
        master.gain.setValueAtTime(0.0001, t0);
        master.gain.exponentialRampToValueAtTime(0.16, t0 + 1.1);
        master.gain.setValueAtTime(0.16, t0 + 10.2);
        master.gain.exponentialRampToValueAtTime(0.0001, t0 + 11.6);
        master.connect(c.destination);
        // Calm generated hold music: warm pad + small bell melody. This avoids
        // the old short repeated tone that sounded like "داد داد" to visitors.
        [196.0, 246.94, 293.66].forEach(function (f, idx) {
          trackNode(note(master, idx === 0 ? 'sine' : 'triangle', f, t0, 0.055 - idx * 0.01, 1.4, 10.0, 11.5, 0.2));
        });
        [392.0, 329.63, 369.99, 293.66, 329.63, 246.94, 293.66, 329.63, 392.0, 493.88, 440.0, 392.0].forEach(function (f, idx) {
          trackNode(note(master, 'sine', f, t0 + 0.55 + idx * 0.78, 0.045, 0.08, 0, 0.58, 0.06));
        });
      } catch (_) { stopHoldNodes(); }
    }
    function getAnnouncementUrl() {
      var cfg = lastCfg || {};
      var q = cfg.ringback_queue_audio_urls || {};
      var key = queuePosition == null ? '' : String(queuePosition);
      return (key && q[key]) || cfg.ringback_announcement_audio_url || '';
    }
    function playAnnouncementAudio(force) {
      if (!active || phase !== 'hold' || muted) return false;
      var url = getAnnouncementUrl();
      if (!url) return false;
      var now = Date.now();
      if (!force && now - lastSpeakAt < 14000) return true;
      try {
        if (!announceAudioEl || announceAudioEl.src !== url) {
          if (announceAudioEl) pause(announceAudioEl);
          announceAudioEl = new Audio(url);
        }
        announceAudioEl.loop = false;
        announceAudioEl.volume = 0.72;
        announceAudioEl.currentTime = 0;
        var p = announceAudioEl.play();
        lastSpeakAt = now;
        if (p && p.then) p.then(function () { needsGesture = false; }).catch(function (err) { if (denied(err)) blocked(); });
        return true;
      } catch (_) { blocked(); return true; }
    }
    function getVoices() {
      try { return (window.speechSynthesis && window.speechSynthesis.getVoices && window.speechSynthesis.getVoices()) || []; } catch (_) { return []; }
    }
    function pickVoice(loc) {
      var voices = getVoices(), lang = langTag(loc).toLowerCase(), near = null;
      // The language's own region, else the first voice of the language.
      for (var i = 0; i < voices.length; i++) {
        var v = String(voices[i].lang || '').toLowerCase();
        if (v === lang) return voices[i];
        if (!near && v.slice(0, 2) === lang.slice(0, 2)) near = voices[i];
      }
      return near;
    }
    function speakAnnounce(force) {
      if (!active || phase !== 'hold' || !announceText || muted) return;
      if (playAnnouncementAudio(force)) return;
      // Persian browser TTS is unreliable on many systems and can read the
      // sentence with an English/default engine. For fa, only use an explicit
      // uploaded audio file; otherwise keep the generated hold music playing.
      if (locale === 'fa') return;
      var now = Date.now();
      if (!force && now - lastSpeakAt < 12000) return;
      try {
        if (!window.speechSynthesis) return;
        var voice = pickVoice(locale);
        if (!voice && locale !== 'en') {
          if (!pendingVoiceRetry) {
            pendingVoiceRetry = setTimeout(function () {
              pendingVoiceRetry = null;
              speakAnnounce(true);
            }, 900);
          }
          if (now - lastSpeakAt < 2600) return;
        }
        if (!voice && locale !== 'en') return;
        var u = new window.SpeechSynthesisUtterance(announceText);
        u.lang = langTag(locale);
        if (voice) u.voice = voice;
        u.rate = 0.88;
        u.pitch = 1;
        u.volume = 0.62;
        hush();
        lastSpeakAt = now;
        window.speechSynthesis.speak(u);
      } catch (_) {}
    }
    function clearTimers() {
      [timer, holdTimer, speakTimer].forEach(clearInterval);
      [announceDelayTimer, pendingVoiceRetry].forEach(clearTimeout);
      timer = holdTimer = speakTimer = announceDelayTimer = pendingVoiceRetry = null;
      stopHoldNodes();
    }
    function startPhase() {
      clearTimers();
      if (!active) return;
      if (audioEl) setVolume();
      // A music URL handles its own loop: only the hold's announcements are scheduled.
      if (mode === 'tone') {
        if (phase === 'ring') {
          ringOnce();
          timer = setInterval(ringOnce, 2800);
        } else {
          holdMusicLoop();
          holdTimer = setInterval(holdMusicLoop, 11000);
        }
      }
      if (phase === 'hold' && announceText) {
        announceDelayTimer = setTimeout(function () { announceDelayTimer = null; speakAnnounce(true); }, 1400);
        speakTimer = setInterval(function () { speakAnnounce(false); }, 18000);
      }
    }
    return {
      prime: function () { unlock(); },
      setLocale: function (loc, text) {
        if (loc) locale = String(loc);
        if (text != null) announceText = String(text || '');
      },
      setQueuePosition: function (pos) {
        var next = typeof pos === 'number' ? pos : null;
        if (next === queuePosition) return;
        queuePosition = next;
        // Position changed → force re-announcement so visitor hears the new
        // position-specific audio (or generic announcement) immediately.
        if (active && phase === 'hold') {
          if (announceAudioEl) pause(announceAudioEl);
          announceAudioEl = null;
          lastSpeakAt = 0;
          try { speakAnnounce(true); } catch (_) {}
        }
      },
      setPhase: function (p) {
        var next = p === 'ring' ? 'ring' : 'hold';
        if (next === phase) return;
        phase = next;
        if (phase === 'ring') hush();
        if (active) startPhase();
      },
      start: function (cfg) {
        lastCfg = cfg || lastCfg || {};
        mode = (lastCfg && lastCfg.ringback_mode) || 'tone';
        if ((lastCfg && lastCfg.ringback_enabled === false) || mode === 'off') { Ringback.stop(); return; }
        active = true;
        if (mode === 'music' && lastCfg.ringback_music_url) {
          try {
            if (!audioEl) audioEl = new Audio(lastCfg.ringback_music_url);
            audioEl.loop = true; setVolume();
            // The music cannot be played: the generated tone instead.
            var toTone = function () {
              pause(audioEl);
              audioEl = null; mode = 'tone'; unlock(); startPhase();
            };
            audioEl.onerror = function () { if (active) toTone(); };
            var p = audioEl.play();
            if (p && p.then) p.then(function () { needsGesture = false; }).catch(function (err) {
              if (denied(err)) blocked(); else toTone();
            });
          } catch (_) { blocked(); }
          startPhase();
          return;
        }
        mode = 'tone';
        unlock();
        startPhase();
      },
      stop: function () {
        active = false; needsGesture = false;
        clearTimers();
        hush();
        [audioEl, announceAudioEl].forEach(function (a) { try { a.pause(); a.src = ''; } catch (_) {} });
        audioEl = announceAudioEl = null;
      },
      // Never `this`: the presentation calls these on the facade it is lent.
      startFromGesture: function (cfg) {
        lastCfg = cfg || lastCfg || {};
        unlock();
        Ringback.start(lastCfg);
        // After refresh/navigation the first user tap must unlock the actual
        // uploaded queue-position announcement too, not only the background
        // hold music. Play it immediately while the gesture is still active.
        if (active && phase === 'hold' && !muted) {
          try { speakAnnounce(true); } catch (_) {}
        }
      },
      needsGesture: function () { return !!needsGesture; },
      isActive: function () { return active; },
      isMuted: function () { return !!muted; },
      setMuted: function (m) {
        muted = !!m;
        try { window.sessionStorage.setItem('ccw_ringback_muted', muted ? '1' : '0'); } catch (_) {}
        if (audioEl) setVolume();
        if (muted) {
          clearTimers();
          hush();
          if (announceAudioEl) pause(announceAudioEl);
        } else if (active) {
          startPhase();
        }
      },
    };
  })();

  function CallCenterWidgetCtor() {
    this.state = STATES.LOADING;
    // Contract §3: the level meter running (E20), the label closed for the
    // session (E14); the visitor's connection (E12), the callback booked for
    // later (E11).
    this.open = this.transferring = this.audioMeterLive = this.labelDismissed = false;
    this.connectionQuality = this.callbackBooking = null;
    this._forget();
    this.formData = {
      name: '', email: '', phone: '', subject: '', message: '',
      call_type: 'voice', consent: false, department_id: '',
      callback_channel: 'audio', callback_urgency: 'normal',
      callback_when: 'now', callback_scheduled_for: '',
      hp_company: '', custom: {},
    };
    this.callbackOpenedAt = this.callbackCooldownUntil = 0;
    this.locale = 'en';
    this.availableLocales = ['en'];
    this.localeStorageKey = LOCALE_KEY;
  }

  /**
   * What one call, or one form, leaves behind: the call and its line, its
   * media, its rating, the last callback request (E3; the booked one stays
   * on the launcher until its time, E11) and the error with its key (E15).
   */
  CallCenterWidgetCtor.prototype._forget = function () {
    this.callId = this.call = this._inAt = this.queueStartedAt = this.queuePosition = this.queueEta = this.connectStatus = this.joinInfo = this.error = this.errorKey
      = this.operatorName = this.callStartedAt = this.endedCallId = this.callbackId = this.callbackSending = this._lastAgentId = null;
    this.micOn = this.camOn = this.cameraDenied = this.ratingSubmitted = this.ratingSending = false;
    this.endedDuration = this.ratingValue = 0;
    this.ratingComment = '';
  };

  /** A part of the bootstrap (`config`, `departments`, …), an empty object when it has none. */
  CallCenterWidgetCtor.prototype._of = function (part) {
    return (this.bootstrap && this.bootstrap[part]) || {};
  };

  /** The visitor's saved contact, and the forms filled in with it; an e-mail that is not one counts as none. */
  CallCenterWidgetCtor.prototype._know = function (contact) {
    var f = this.formData;
    if (badEmail(contact.email)) contact = Object.assign({}, contact, { email: null });
    this.identifiedContact = contact;
    ['name', 'email', 'phone'].forEach(function (k) { f[k] = contact[k] || f[k]; });
  };

  /** The sound of a wait: `hold` (the music, the announcement) or `ring`; `how`: startFromGesture inside a click. */
  CallCenterWidgetCtor.prototype._ring = function (phase, how) {
    try {
      Ringback.setLocale(this.locale, this.t('queue_wait_announce'));
      Ringback.setQueuePosition(this.queuePosition);
      Ringback.setPhase(phase);
      Ringback[how || 'start'](this._of('queue_experience'));
    } catch (_) {}
  };

  /** The server's call states with an operator: the visitor is in the call, not in the line. */
  function isLive(state) { return ['active', 'ringing', 'connecting'].indexOf(state) >= 0; }

  CallCenterWidgetCtor.prototype.t = function (key, vars) {
    var fa = this.locale === 'fa';
    // Per-workspace overrides (set in Identity & Branding) take priority, in
    // their own language only (E8: an English text never shows in Persian).
    try {
      var ct = this.bootstrap && this.bootstrap.config && this.bootstrap.config.custom_texts;
      var ov = ct && ct[this.locale] && ct[this.locale][key];
      if (ov && typeof ov === 'string' && ov.trim()) return formatText(ov, vars, fa);
    } catch (_) {}
    if (key === 'powered_by') {
      var brand = this.poweredByBrand();
      if (!brand) return '';
      vars = Object.assign({}, vars || {}, { brand: brand });
    }
    return formatText(i18nText(this.locale, key), vars, fa);
  };

  /**
   * The platform the "powered by" line credits. The International edition
   * takes it from the bootstrap (the platform's own name, the same source
   * the chat widget uses; none = no line); anything else keeps the Iran
   * region's words exactly. (The RESPOK build has no such words: there every
   * edition takes the bootstrap's name.)
   */
  CallCenterWidgetCtor.prototype.poweredByBrand = function () {
    var b = this.bootstrap || {};
    if (LOCAL_KIT && b.edition !== 'international') return LOCAL_POWERED_BY_BRAND[this.locale] || LOCAL_POWERED_BY_BRAND.en;
    var pb = b.powered_by;
    if (!pb || typeof pb !== 'object') return '';
    var names = pb.brands && typeof pb.brands === 'object' ? pb.brands : {};
    var name = names[this.locale] || pb.brand || '';
    return typeof name === 'string' ? name.trim() : '';
  };

  /**
   * The International edition's credit drawn with the platform's logo: the
   * localized label split around the brand ("Powered by ‹logo›",
   * "‹logo› tarafından desteklenmektedir") and the logo's absolute URL.
   * The Iran region's edition draws its local logotype the same way when the
   * bootstrap carries `powered_by_logo`. null — draw the text as before —
   * without a logo, or when the workspace wrote its own "powered by" text.
   * `custom`: the logo is the one the platform uploaded (the bootstrap says
   * so), which the panel draws as an image over the kit's own art.
   */
  CallCenterWidgetCtor.prototype.poweredByParts = function () {
    var b = this.bootstrap || {};
    // The Iranian edition (edition 'iran' exactly, never an unknown one)
    // draws its local Persian logotype in the brand's place when the server
    // names it (`powered_by_logo`); without it the words stay as they were.
    var iranKit = LOCAL_KIT && b.edition === 'iran' && typeof b.powered_by_logo === 'string' && !!b.powered_by_logo;
    if (!iranKit && (b.edition !== 'international' || !b.powered_by)) return null;
    var logo = iranKit ? b.powered_by_logo : b.powered_by.logo;
    if (typeof logo !== 'string' || !logo) return null;
    if (/^\//.test(logo) && !/^\/\//.test(logo)) logo = String(this.origin || '') + logo;
    if (!/^https?:\/\//i.test(logo)) return null;
    try {
      var ct = b.config && b.config.custom_texts;
      if (ct && ct[this.locale] && ct[this.locale].powered_by) return null;
    } catch (_) { return null; }
    var brand = this.poweredByBrand();
    if (!brand) return null;
    var full = formatText(i18nText(this.locale, 'powered_by'), { brand: '\u0001' });
    var at = full.indexOf('\u0001');
    if (at < 0) return null;
    var custom = iranKit ? b.powered_by_logo_custom === true : b.powered_by.custom === true;
    return { before: full.slice(0, at), after: full.slice(at + 1), logo: logo, brand: brand, custom: custom };
  };

  /** The "powered by" link (International edition only; null = not a link). */
  CallCenterWidgetCtor.prototype.poweredByUrl = function () {
    var b = this.bootstrap || {};
    if (b.edition !== 'international' || !b.powered_by) return null;
    var url = b.powered_by.url;
    return typeof url === 'string' && /^https?:\/\//i.test(url) ? url : null;
  };

  CallCenterWidgetCtor.prototype.setLocale = function (locale) {
    locale = normalizeLocale(locale) || this.locale || 'en';
    if (this.availableLocales.indexOf(locale) < 0) return;
    var self = this;
    this.wantedLocale = locale;
    // The core (runtime-core.js) has the languages the loader ran with it:
    // another one is fetched first (l.js loadLocale); the last pick wins,
    // and one that does not load leaves the widget as it was.
    if (!I18N[locale] && this.loadLocale) {
      this.loadLocale(locale, function () {
        if (I18N[locale] && self.wantedLocale === locale) self.setLocale(locale);
      });
      return;
    }
    this.locale = locale;
    if (!this.preview) try { window.localStorage.setItem(this.localeStorageKey, locale); } catch (_) {}
    if (this.root) this.render();
  };

  /** The widget's languages and the one it starts in, for this bootstrap (`preview`: never a stored pick). */
  function pickLocale(bootstrap, preview) {
    var i18n = (bootstrap && bootstrap.i18n) || {};
    locales = BUILT_IN.concat((i18n.languages || []).map(function (l) { return l.id; }));
    var available = (i18n.available_locales || []).map(normalizeLocale).filter(Boolean);
    if (!available.length) available = ['en'];
    var stored = null;
    // The dashboard's preview shows the language it is given, never a stored one.
    if (!preview) try { stored = normalizeLocale(window.localStorage.getItem(LOCALE_KEY)); } catch (_) {}
    var nav = normalizeLocale((navigator.languages && navigator.languages[0]) || navigator.language);
    var def = normalizeLocale(i18n.default_locale) || 'en';
    var locale = available.indexOf(stored) >= 0 ? stored
      : available.indexOf(def) >= 0 ? def
      : available.indexOf(nav) >= 0 ? nav
      : available[0];
    // For a pack that does not load: a language of the widget's own.
    return { available: available, locale: locale, own: BUILT_IN.indexOf(locale) >= 0 ? locale
      : available.filter(function (l) { return BUILT_IN.indexOf(l) >= 0; })[0] || 'en' };
  }

  CallCenterWidgetCtor.prototype.initLocale = function () {
    var pick = pickLocale(this.bootstrap, this.preview);
    this.availableLocales = pick.available;
    this.locale = I18N[pick.locale] ? pick.locale : pick.own;
  };

  /**
   * For l.js before it mounts: the language this bootstrap starts the widget
   * in when its strings are not here yet (the core ships none), else null.
   * Asked again with a pack still missing (it did not load): the language
   * shown in its place.
   */
  CallCenterWidgetCtor.prototype.missingLocale = function (bootstrap) {
    var pick = pickLocale(bootstrap, false);
    var locale = this.asked === pick.locale && !I18N[pick.locale] ? pick.own : pick.locale;
    this.asked = pick.locale;
    return I18N[locale] ? null : locale;
  };

  CallCenterWidgetCtor.prototype.mount = function (opts) {
    if (this.__mounted__) return;
    this.__mounted__ = true;
    this.apiBase = opts.apiBase;
    this.origin = opts.origin;
    this.assetsVersion = opts.assetsVersion || (opts.bootstrap && opts.bootstrap.assets_version) || '';
    this.runtimeAssetSuffix = opts.runtimeAssetSuffix || (this.assetsVersion ? ('?v=' + encodeURIComponent(String(this.assetsVersion).slice(0, 16))) : '');
    this.activeSessionKey = opts.activeSessionKey || '';
    this.bootstrap = opts.bootstrap;
    // The dashboard's preview remembers nothing from (or for) the visitor's session.
    if (opts.preview !== true) {
      try { this.labelDismissed = window.sessionStorage.getItem('ccw_label_dismissed') === '1'; } catch (_) {}
    }
    this.checkBooking(true);
    this.loadLiveKitSdk = opts.loadLiveKitSdk || null;
    // The loader's hook for the panel module (l.js ensurePanel): the
    // presentation asks for it on the visitor's first intent.
    this.loadPanel = typeof opts.loadPanel === 'function' ? opts.loadPanel : null;
    // And for a language the core was not run with (l.js ensureLocale).
    this.loadLocale = typeof opts.loadLocale === 'function' ? opts.loadLocale : null;
    this.preview = opts.preview === true;
    this.session = opts.bootstrap && opts.bootstrap.session;
    this.initLocale();

    // Pre-fill from previously identified contact (returning visitor).
    var prefill = opts.bootstrap && opts.bootstrap.visitor && opts.bootstrap.visitor.contact;
    if (prefill) this._know(prefill);

    var registry = window.CallWidgetPresentations;
    var requestedPresentation = this.bootstrap && this.bootstrap.config && this.bootstrap.config.widget_template_id;
    this.presentation = registry && registry.resolve(requestedPresentation);
    if (!this.presentation) return;
    var presentationHost = this.presentation.createHost({
      origin: this.origin,
      runtimeAssetSuffix: this.runtimeAssetSuffix,
      assetUrl: typeof opts.assetUrl === 'function' ? opts.assetUrl : null,
      fontsUrl: typeof opts.fontsUrl === 'string' ? opts.fontsUrl : null,
      bootstrap: this.bootstrap,
    });
    this.root = presentationHost.root;
    this.presentationInstance = null;

    if (!this.bootstrap || this.bootstrap.status !== 'ok') {
      this.state = STATES.OFFLINE; this.render(); return;
    }
    this.state = (this.isOnline() ? STATES.ONLINE : STATES.OFFLINE);
    this.render();
    // Resume any in-flight call across refresh / navigation.
    try { this.resumeActiveCall(); } catch (_) {}
    this.watchPresence();
  };

  /**
   * Offline only because nobody is available: asks again every minute while
   * the offline screen and the page are shown (30 times at most), and comes
   * online when an operator does (the bootstrap is memoised on the server,
   * 30 s). Never in the preview.
   */
  CallCenterWidgetCtor.prototype.watchPresence = function () {
    var self = this;
    var b = this.bootstrap || {};
    var caps = b.capabilities || {};
    if (this.preview || this._presenceTimer || !(caps.voice || caps.video) || !b.presence || b.presence.any_available !== false || !b.workspace_id) return;
    var left = 30;
    this._presenceTimer = setInterval(function () {
      // Another screen (the callback form) or a hidden page waits, and counts for none of the 30.
      if (self.state !== STATES.OFFLINE || page.visibilityState === 'hidden') return;
      if (--left < 0) { clearInterval(self._presenceTimer); self._presenceTimer = null; return; }
      self._refresh().then(function (j) {
        if (!j || !j.presence || j.presence.any_available !== true || self.state !== STATES.OFFLINE) return;
        self.bootstrap.presence = j.presence;
        clearInterval(self._presenceTimer); self._presenceTimer = null;
        self.state = STATES.ONLINE;
        self.render();
      });
    }, 60000);
  };

  /**
   * The bootstrap once more; null when there is none to be had. Its session
   * replaces the page's (a page load's is short), never a call's own.
   */
  CallCenterWidgetCtor.prototype._refresh = function () {
    var self = this;
    return fetch(this.apiBase + '/api/call-widget/bootstrap?workspaceId=' + encodeURIComponent(this.bootstrap.workspace_id), { credentials: 'include', headers: this._asVisitor({}) })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) {
        if (!j || j.status !== 'ok') return null;
        if (!self.callId && j.session) self.session = j.session;
        return j;
      }).catch(function () { return null; });
  };

  // Online: a call channel is on and someone takes calls. With nobody
  // available (`presence`, the operators' call center status) the widget is
  // offline, so the workspace's offline behaviour applies (hide, the offline
  // message, a callback). A server without presence keeps the channels' rule.
  CallCenterWidgetCtor.prototype.isOnline = function () {
    // The visitor's call is open in another page: the home screen, which offers to continue it here.
    if (this.heldCall) return true;
    var caps = this.bootstrap && this.bootstrap.capabilities;
    var pr = this.bootstrap && this.bootstrap.presence;
    return !!caps && !!(caps.voice || caps.video) && !(pr && pr.any_available === false);
  };

  // The five placements (right, left, top_right, top_left, bottom_center)
  // and the spellings stored before them: a stored `bottom-left` is left.
  var POSITION_ALIASES = {
    right: 'right', 'bottom-right': 'right', bottom_right: 'right',
    left: 'left', 'bottom-left': 'left', bottom_left: 'left',
    top_right: 'top_right', 'top-right': 'top_right',
    top_left: 'top_left', 'top-left': 'top_left',
    bottom_center: 'bottom_center', 'bottom-center': 'bottom_center', center: 'bottom_center',
  };
  /** The map's own value for `key` (never what an object inherits), else undefined. */
  function own(map, key) { return Object.prototype.hasOwnProperty.call(map, key) ? map[key] : undefined; }

  CallCenterWidgetCtor.prototype.position = function () {
    return own(POSITION_ALIASES, this._of('config').widget_position) || 'right';
  };

  CallCenterWidgetCtor.prototype.persistActiveSession = function () {
    if (!this.activeSessionKey || !this.session || !this.callId) return;
    try { window.sessionStorage.setItem(this.activeSessionKey, this.session); } catch (_) {}
  };

  /** The session of the call this browser tab was in, kept over a refresh or a click to the site's next page. */
  CallCenterWidgetCtor.prototype._ownSession = function () {
    try { return window.sessionStorage.getItem(this.activeSessionKey); } catch (_) {}
  };

  CallCenterWidgetCtor.prototype.clearActiveSession = function () {
    // The call is over for the site's other pages too.
    if (this._bc && !this.heldCall) {
      this._bc.postMessage('free');
      this._bc.close();
      this._bc = null;
    }
    if (!this.activeSessionKey) return;
    try { window.sessionStorage.removeItem(this.activeSessionKey); } catch (_) {}
  };

  /**
   * Did the visitor switch `kind` (`audio`: the microphone, `video`: the
   * camera) off in this call? `set` keeps their press. It holds wherever the
   * call goes on (the site's next page, another tab), where that device is
   * then not opened; another call's answer counts for nothing.
   */
  CallCenterWidgetCtor.prototype._off = function (kind, set) {
    kind = 'ccw_call_off_' + kind;
    try {
      if (set != null) window.localStorage.setItem(kind, set ? this.callId : '');
      return window.localStorage.getItem(kind) === this.callId;
    } catch (_) {}
  };

  /**
   * E11: the callback booked for a time stays on the launcher until then, on
   * every visit (localStorage, scoped like the active call's session key:
   * `ccw_callback_booking:<workspace|key|default>:<apiBase>`).
   */
  CallCenterWidgetCtor.prototype.bookingKey = function () {
    var k = this.activeSessionKey, i = k.indexOf(':');
    return i > 0 ? 'ccw_callback_booking' + k.slice(i) : '';
  };
  CallCenterWidgetCtor.prototype.setBooking = function (b) {
    var key = this.bookingKey();
    this.callbackBooking = b;
    try {
      if (!key) return;
      if (b) window.localStorage.setItem(key, JSON.stringify(b));
      else window.localStorage.removeItem(key);
    } catch (_) {}
  };
  /** The booking (`stored`: the one kept in this browser), dropped once its time has passed. */
  CallCenterWidgetCtor.prototype.checkBooking = function (stored) {
    var b = this.callbackBooking, key = this.bookingKey();
    if (stored && key) {
      try { b = JSON.parse(window.localStorage.getItem(key)); } catch (_) { b = 0; }
    }
    if (b && typeof b.callbackId === 'string' && Date.parse(b.scheduled_for) > Date.now()) {
      this.callbackBooking = { callbackId: b.callbackId, scheduled_for: String(b.scheduled_for), channel: b.channel === 'video' ? 'video' : 'audio', urgency: b.urgency === 'urgent' ? 'urgent' : 'normal' };
    } else if (b !== null) {
      this.setBooking(null);
    }
  };

  /** E14: the visitor closed the launcher's label; it stays closed for the session. */
  CallCenterWidgetCtor.prototype.dismissLabel = function () {
    this.labelDismissed = true;
    try { if (!this.preview) window.sessionStorage.setItem('ccw_label_dismissed', '1'); } catch (_) {}
    this.render();
  };

  /** E2: leave the rating without sending one. */
  CallCenterWidgetCtor.prototype.skipRating = function () {
    this.reset();
  };

  /**
   * `headers`, with who the visitor is in a browser that keeps no cookie of
   * ours: the bootstrap then answers a credential
   * (server/services/widget/visitorIdentity.ts).
   */
  CallCenterWidgetCtor.prototype._asVisitor = function (headers) {
    var vc = this.bootstrap && this.bootstrap.visitor_credential;
    if (vc) headers['x-widget-visitor'] = vc;
    return headers;
  };

  CallCenterWidgetCtor.prototype.api = function (path, opts) {
    opts = opts || {};
    if (this.preview) {
      return Promise.resolve({ ok: false, status: 409, body: { error: 'preview_mode' } });
    }
    var headers = this._asVisitor({ 'Content-Type': 'application/json' });
    if (this.session) headers['x-cc-session'] = this.session;
    var self = this, mine = this._ownSession();
    if (mine) headers['x-cc-active-call'] = mine;
    return fetch(this.apiBase + path, {
      method: opts.method || 'GET',
      headers: Object.assign(headers, opts.headers || {}),
      body: opts.body ? JSON.stringify(opts.body) : undefined,
      credentials: 'include',
      // The page is going: the request outlives it.
      keepalive: opts.last,
    }).then(function (r) { return r.json().then(function (j) { return { ok: r.ok, status: r.status, body: j }; }); }).then(function (r) {
      // The page outlived its session (outside a call): a new one, and the same request once more.
      if (r.status !== 401 || opts.again || opts.headers || self.callId) return r;
      return self._refresh().then(function (j) {
        return j && j.session ? self.api(path, Object.assign({ again: true }, opts)) : r;
      });
    });
  };

  CallCenterWidgetCtor.prototype.toggleOpen = function () {
    this.open = !this.open;
    this.render();
  };

  CallCenterWidgetCtor.prototype.startCall = function (callType) {
    var cfg = this.bootstrap.config || {};
    // Prime audio output inside this click handler so the ringback can
    // actually play later, after the async /calls/request round-trip.
    Ringback.prime();
    this.formData.call_type = callType;
    // Auto-select sole department for the chosen channel, otherwise reset.
    var depts = this._of('departments');
    var list = (callType === 'video' ? depts.video : depts.voice) || [];
    this.formData.department_id = (list.length === 1) ? list[0].id : '';
    var rec = this._of('recording');
    var consentNeeded = !!(rec.effective_enabled && rec.consent_required);
    var passiveNotice = !!(rec.effective_enabled && !rec.consent_required);
    var needsDepartmentChoice = list.length > 1;
    // Returning visitors with a known contact identity skip the pre-call
    // form unless we still need consent / department choice / a notice, or
    // a required field their contact does not answer.
    var alreadyIdentified = !!(this.identifiedContact && this.identifiedContact.id);
    var needFormFields = cfg.pre_call_form_enabled && (!alreadyIdentified || this.validatePreCallForm());
    if (needFormFields || consentNeeded || passiveNotice || needsDepartmentChoice) {
      this.state = STATES.PRE_CALL; this.render(); return;
    }
    this.submitCall();
  };

  CallCenterWidgetCtor.prototype.submitCall = function () {
    var self = this;
    // Re-prime in case the user reached submitCall via the pre-call form
    // (a different click than the initial Voice/Video button).
    Ringback.prime();
    // Start while still inside the click gesture. Starting after the
    // /calls/request promise resolves is blocked by Safari/Chrome autoplay
    // rules on many devices, even if the AudioContext was primed earlier.
    this._ring('hold', 'startFromGesture');
    var rec = this._of('recording');
    var consentNeeded = !!(rec.effective_enabled && rec.consent_required);
    var invalidField = this.validatePreCallForm();
    this.formData.email = String(this.formData.email || '').trim();
    this.error = invalidField ? invalidField.label + ': ' + this.t('required')
      : badEmail(this.formData.email) ? this.t('err_email')
      : consentNeeded && !this.formData.consent ? this.t('err_recording_required') : null;
    if (this.error) { Ringback.stop(); this.render(); return; }
    var consentAt = this.formData.consent ? new Date().toISOString() : null;
    this.state = STATES.LOADING; this.render();
    // E21: a cancel (any reset) while this request is on its way makes it stale.
    var gen = this._reqGen = (this._reqGen || 0) + 1;
    this.api('/api/call-widget/calls/request', {
      method: 'POST',
      body: {
        call_type: this.formData.call_type,
        visitor_name: this.formData.name || null,
        visitor_email: this.formData.email || null,
        visitor_phone: this.formData.phone || null,
        subject: this.formData.subject || null,
        page_url: cleanPageUrl(),
        page_title: String(page.title),
        consent_recording: !!this.formData.consent,
        recording_consent: !!this.formData.consent,
        recording_consent_at: consentAt,
        department_id: this.formData.department_id || null,
        form_data: Object.assign({}, this.formData.custom || {}),
      },
    }).then(function (r) {
      if (gen !== self._reqGen) {
        // The visitor cancelled meanwhile: cancel the call this made, with
        // the session its answer is bound to; no queue, no ring.
        var made = r.ok && r.body;
        // (The call another page holds is not this one's to cancel.)
        if (made && made.call_id && made.call_id !== (self.heldCall || {}).call_id) self._send(made.call_id, '/cancel', made.session || self.session);
        return;
      }
      if (!r.ok) {
        Ringback.stop();
        var code = r.body && r.body.error;
        // Something of the form (also a value the server cannot take): back
        // to it. Any other refusal: the error screen. Always the widget's
        // own sentence, never the server's `message` (English) or its code.
        var key = code === 'recording_consent_required' ? 'err_recording_accept' : own(CALLBACK_ERRORS, code);
        var formError = key === 'err_recording_accept' || key === 'err_department';
        self.error = self.t(formError ? key : 'err_failed_start');
        self.state = formError || (code === 'invalid_body' && self._of('config').pre_call_form_enabled) ? STATES.PRE_CALL : STATES.ERROR;
        self.render(); return;
      }
      if (r.body.contact && r.body.contact.id) self._know(r.body.contact);
      self._enter(r.body);
    }).catch(function () {
      if (gen !== self._reqGen) return;
      // A network or script error: the widget's own sentence, never the
      // browser's English ('Failed to fetch').
      Ringback.stop();
      self.error = self.t('err_failed_start');
      self.state = STATES.ERROR; self.render();
    });
  };

  /**
   * The widget is in call `a` from here on (a new one, or one the bootstrap
   * or the server's answer resumed): its session, its place in the line, its
   * screen, its sound and its polling.
   */
  CallCenterWidgetCtor.prototype._enter = function (a, restored) {
    var self = this, bc = this._tabs(a.call_id, function (said) {
      if (said === 'ask') bc.postMessage('held');
      else if (said === 'take') self._elsewhere(a);
    });
    if (bc) bc.postMessage('take');
    // The media client comes while the call waits, not after the answer
    // (one that does not come is asked for again then: connectMedia).
    if (this.loadLiveKitSdk) this.loadLiveKitSdk(noop);
    this.heldCall = null;
    this._entered = a;
    this.session = a.session || this.session;
    this.callId = a.call_id;
    this.persistActiveSession();
    var asked = Date.parse(a.created_at);
    this.queueStartedAt = asked || Date.now();
    this._clockSet = !asked;
    this.queuePosition = typeof a.queue_position === 'number' ? a.queue_position : null;
    this.queueEta = null;
    if (a.call_type) this.formData.call_type = a.call_type === 'video' ? 'video' : 'voice';
    var live = isLive(a.call_state || a.state);
    this.state = live ? STATES.IN_CALL : STATES.QUEUE;
    this.render();
    if (live) {
      // A restored call rings until its operator is in the room (E6).
      if (restored) this._ring('ring'); else Ringback.stop();
      this.startPolling();
      this.requestJoinToken();
      return;
    }
    // Start ringback (visitor-side on-hold audio). Always begin in hold
    // phase — gentle pad + spoken "please wait" announcement. Phase only
    // flips to 'ring' when the server reports call.state = 'ringing' /
    // 'connecting' / 'active' (operator is actually being rung). Queue
    // position alone never triggers ringing.
    this._ring('hold');
    if (Ringback.needsGesture()) this.render();
    this.startPolling();
    this.startTimer();
  };

  CallCenterWidgetCtor.prototype.validatePreCallForm = function () {
    var cfg = this._of('config');
    var schema = Array.isArray(cfg.pre_call_form_schema) ? cfg.pre_call_form_schema : [];
    if (!cfg.pre_call_form_enabled || !schema.length) return null;
    for (var i = 0; i < schema.length; i++) {
      var field = schema[i];
      if (!field || !field.required) continue;
      var value = ['name', 'email', 'phone', 'subject'].indexOf(field.id) >= 0
        ? this.formData[field.id]
        : this.formData.custom && this.formData.custom[field.id];
      if (field.type === 'checkbox' ? value !== true : !String(value || '').trim()) return field;
    }
    return null;
  };

  CallCenterWidgetCtor.prototype.startTimer = function () {
    var self = this;
    this.stopTimer();
    this.timer = setInterval(function () {
      // Every second: the wait's clock, and the callback offer once its time has come.
      if (self.state === STATES.QUEUE) self.render();
    }, 1000);
  };
  CallCenterWidgetCtor.prototype.stopTimer = function () {
    clearInterval(this.timer);
    this.timer = null;
  };

  // ── In-call duration timer (visitor-side) ──────────────────────────
  CallCenterWidgetCtor.prototype.startCallTimer = function () {
    var self = this;
    this.stopCallTimer();
    this.callTimer = setInterval(function () {
      if (self.callStartedAt && self.state === STATES.IN_CALL) self.render();
    }, 1000);
  };
  CallCenterWidgetCtor.prototype.stopCallTimer = function () {
    clearInterval(this.callTimer);
    this.callTimer = null;
  };

  CallCenterWidgetCtor.prototype.submitRating = function () {
    var self = this;
    // Once per call: a second tap while it is on its way sends nothing.
    if (!self.endedCallId || !self.ratingValue || self.ratingSending || self.ratingSubmitted) return;
    var id = self.endedCallId;
    self.ratingSending = true;
    // Saved or not, the visitor is thanked, never stuck.
    self._send(id, '/rate', self.session, { rating: self.ratingValue, comment: self.ratingComment || null }).then(function () {
      // Late, once the visitor has left that call: nothing of the next one's.
      if (self.endedCallId !== id) return;
      self.ratingSubmitted = true;
      self.render();
    });
  };

  CallCenterWidgetCtor.prototype.startPolling = function () {
    var self = this;
    this.stopPolling();
    // Every 2 s while the visitor waits, so the answer shows at once; every
    // 5 s in the call, and in a page nobody looks at. No answer (no
    // connection, a page that is not JSON): the next poll asks again; never
    // an error on the customer's page.
    var ask = function () {
      self.poll = setTimeout(ask, self.state === STATES.QUEUE && page.visibilityState !== 'hidden' ? 2000 : 5000);
      var p = self.pollOnce(); if (p) p.catch(noop);
    };
    ask();
  };
  CallCenterWidgetCtor.prototype.stopPolling = function () { clearTimeout(this.poll); this.poll = null; };

  /** The status's operator reference as this release sends it (callWidget.ts operatorReference). */
  var AGENT_REF = /^[0-9a-f]{16}$/;

  CallCenterWidgetCtor.prototype.pollOnce = function () {
    var id = this.callId;
    if (!id) return;
    var self = this;
    return this.api('/api/call-widget/calls/' + id + '/status').then(function (r) {
      // A call cancelled (or replaced) meanwhile: its answer changes nothing.
      if (!r.ok || self.callId !== id) return;
      var c = r.body.call; if (!c) return;
      self.call = c;
      // This device's clock against the server's (0: a server that does not
      // say its time): what the server stamped counts from there. The wait
      // is set right once, so its clock never jumps on the screen.
      var skew = Date.now() - Date.parse(r.body.server_time) || 0;
      if (!self._clockSet) { self._clockSet = true; self.queueStartedAt += skew; }
      if (typeof r.body.position === 'number') self.queuePosition = r.body.position;
      Ringback.setQueuePosition(self.queuePosition);
      if (typeof r.body.eta_seconds === 'number') self.queueEta = r.body.eta_seconds;
      // Track operator name + detect transfer (operator changed mid-call).
      var newOpName = r.body.operator_name || null;
      var prevAgent = self._lastAgentId || null;
      var nextAgent = c.assigned_agent_id || null;
      // A backend deploy (or its rollback) during the call: an older server
      // sends the operator's id, this one their opaque reference. One turning
      // into the other, the name unchanged, is the same operator: no transfer.
      if (prevAgent && nextAgent && AGENT_REF.test(prevAgent) !== AGENT_REF.test(nextAgent)
        && (!newOpName || !self.operatorName || newOpName === self.operatorName)) prevAgent = nextAgent;
      self._lastAgentId = nextAgent;
      self._polledName = newOpName;
      if (self.state === STATES.IN_CALL && self.transferring) {
        // The reference is back on the operator still in the room: no transfer after all.
        if (nextAgent === self._xferFrom && self._remoteCount > 0) {
          self._endTransfer();
          Ringback.stop();
          self.render();
        }
      } else if (self.state === STATES.IN_CALL && prevAgent && prevAgent !== nextAgent && self._opJoined && !(self._joinedSincePoll && self._remoteCount)) {
        // E19: a transfer, from the reference changing (to another operator,
        // or to none while a department is rung) until the next operator is
        // in the room; before anyone joined, a change is routing re-offering
        // the ring; someone who joined since the last poll is the next
        // operator already (the transfer is over). The call's time runs on
        // (E10); the hold plays meanwhile.
        self.transferring = true;
        self._xferFrom = prevAgent;
        self.operatorName = null;
        // The old operator may have left before this poll saw why.
        if (self.connectStatus === 'operator_left') self.connectStatus = 'waiting_for_operator';
        self._xferTimer = setTimeout(function () {
          // Nobody joined within 120 s: the failure screen, with its callback
          // way out; the call goes on when the old operator is still in (the
          // hand-off is manual: they stay until they hang up).
          self._endTransfer();
          self._live(self._remoteCount ? 'in_call' : 'operator_left');
          Ringback.stop();
          self.render();
        }, 120000);
        if (MEDIA_ON.test(self.connectStatus)) self._ring('hold');
        self.render();
      }
      self._joinedSincePoll = false;
      if (newOpName && newOpName !== self.operatorName && !self.transferring) {
        self.operatorName = newOpName;
        self.render();
      }
      // The call's time runs from when the visitor was in it (connected_at),
      // as the server counts its length, set once; until that is known from
      // the answer, or from "now", so it never stands at 0:00.
      var inAt = c.connected_at;
      if (!self._inAt && (inAt || !self.callStartedAt)) {
        self._inAt = inAt;
        self.callStartedAt = Date.parse(inAt || c.started_at) + skew || (isLive(c.state) ? Date.now() : null);
        if (self.callStartedAt && self.state === STATES.IN_CALL) self.startCallTimer();
      }
      if (['cancelled', 'ended', 'missed', 'failed'].indexOf(c.state) >= 0) {
        // Nobody answered (missed, turned away in the line, or over before
        // the visitor was in it, which lasted nothing): there is no call to
        // rate, so the error screen, with its callback. Called off by the
        // visitor in another tab: home.
        if (c.state === 'missed' || (self.state !== STATES.IN_CALL && (c.state !== 'ended' || c.duration_seconds === 0))) {
          self.reset(c.end_reason === 'visitor_ended' ? null : self.t('no_operator_now'));
          return;
        }
        self._halt();
        self.clearActiveSession();
        self.state = STATES.ENDED; self.render(); return;
      }
      if (isLive(c.state)) {
        if (!self.transferring) Ringback.setPhase('ring');
        if (self.state !== STATES.IN_CALL) {
          Ringback.stop();
          self.state = STATES.IN_CALL; self.render();
          self.requestJoinToken();
        } else if (self.connectStatus === 'pending') {
          // The token did not come (a dropped connection, a server restart): asked for again with each poll.
          self.requestJoinToken();
        }
        // If we've reached connected state and have a start time, ensure
        // the duration ticker is running (survives across re-renders).
        if (self.callStartedAt && !self.callTimer) self.startCallTimer();
      } else {
        // Still queued — refresh queue UI with latest position/eta.
        // Keep playing soft hold music + announcement; do NOT ring just
        // because the visitor is first in queue. Ringing is reserved for
        // when the server actually marks the call as ringing/active.
        Ringback.setPhase('hold');
        if (self.state === STATES.QUEUE) self.render();
      }
    });
  };

  CallCenterWidgetCtor.prototype.requestJoinToken = function () {
    var self = this, id = this.callId;
    this.connectStatus = null;
    // (`screenShare`: what this page can do with a shown screen, set by the presentation where the call may have one.)
    this.api('/api/call-widget/calls/' + id + '/join-token', { method: 'POST', body: this.screenShare && { screen_share: this.screenShare } }).then(function (r) {
      if (self.callId !== id) return;
      if (!r.ok) {
        return self._media('pending');
      }
      self.joinInfo = r.body;
      self._media('token_ready');
      self.connectMedia();
    }).catch(function () { if (self.callId === id) self._media('pending'); });
  };

  // ─── Room tuning + early device capture ────────────────────────────
  // Same numbers as src/lib/livekit-tuning.ts and public/widget/runtime-call.js.
  // The room used to ask for video sized from CSS pixels (a quarter of what a
  // 2x phone shows) and opened the microphone, then the camera, only AFTER
  // the room had connected. The devices are now opened while it connects, in
  // one request; a refusal falls back to the original call below.
  function lkRoomOptions() {
    return {
      adaptiveStream: { pixelDensity: 'screen' },
      dynacast: true,
      publishDefaults: {
        videoCodec: 'vp8',
        dtx: true,
        red: true,
        audioPreset: { maxBitrate: 32000 },
      },
    };
  }

  // Never rejects.
  function precaptureMedia(theRoom, wantAudio, wantVideo) {
    var held = {};
    var disposed = false;
    var stopTrack = function (t) { if (t) { try { t.stop(); } catch (_) {} } };
    var ready = Promise.resolve();
    if (wantAudio || wantVideo) {
      try {
        ready = theRoom.localParticipant.createTracks({
          audio: !!wantAudio,
          video: !!wantVideo,
        }).then(function (tracks) {
          tracks.forEach(function (t) {
            if (disposed) stopTrack(t); else held[t.kind] = t;
          });
        }).catch(function () { /* the fallback at publish time reports it */ });
      } catch (_) {}
    }
    return {
      take: function (kind) { return ready.then(function () { var t = held[kind]; held[kind] = null; return t; }); },
      dispose: function () {
        disposed = true;
        Object.keys(held).forEach(function (kind) { stopTrack(held[kind]); held[kind] = null; });
      },
    };
  }

  // Publishes what the early capture got, else runs `fallback` (the original
  // call); that never once the widget has `left` the room (a hang-up while
  // the browser was still asking), so no device opens for a call that is over.
  function publishEarlyOr(theRoom, pre, kind, source, left, fallback) {
    return pre.take(kind).then(function (track) {
      if (!track) return left() || fallback();
      return theRoom.localParticipant.publishTrack(track, { source: source }).catch(function () {
        try { track.stop(); } catch (_) {}
        return left() || fallback();
      });
    });
  }

  // The relay the join token carries (`turn`, gated by the visitor's country
  // on the server). ICE servers given at connect REPLACE the ones LiveKit
  // sends, its own TURN among them, so only a non-empty list goes in: with
  // none (no relay, or a visitor it is not meant for) LiveKit keeps its own.
  function relayOptions(info) {
    var t = info.turn || {};
    return t.urls && t.urls.length ? { rtcConfig: {
      iceServers: [{ urls: t.urls, username: t.username || undefined, credential: t.credential || undefined }],
      iceTransportPolicy: info.ice_policy === 'relay' ? 'relay' : 'all',
    } } : undefined;
  }

  CallCenterWidgetCtor.prototype.connectMedia = function () {
    var self = this;
    // The call was called off, or ended, before what it waited for came.
    if (!this.callId || this.state !== STATES.IN_CALL) return;
    var info = this.joinInfo || {};
    var connect = info.connect || {};
    if (!connect.supported || !connect.server_url || !info.token) {
      var reason = connect.reason || 'media_not_configured';
      return self._media(reason === 'livekit_url_missing' ? 'provider_client_not_configured'
        : reason === 'provider_client_not_supported' ? reason : 'media_not_configured');
    }
    if (connect.provider !== 'livekit') {
      return self._media('provider_client_not_supported');
    }
    self._media('loading_media_client');
    var LK = window.LivekitClient || window.LiveKit;
    if (!LK && this.loadLiveKitSdk) {
      if (this._mediaLoadPending) return;
      this._mediaLoadPending = true;
      this.loadLiveKitSdk(function (ready) {
        self._mediaLoadPending = false;
        // It serves the call that waits for it now: never one called off
        // meanwhile, but the one that came after it.
        if (!self.callId || self.connectStatus !== 'loading_media_client') return;
        if (ready) self.connectMedia(); else self._media('media_client_missing');
      });
      return;
    }
    if (!LK) {
      return self._media('media_client_missing');
    }
    if (!LK.Room) {
      return self._media('media_client_invalid');
    }
    self._media('connecting_media');
    try {
      var room = new LK.Room(lkRoomOptions());
      self.lkRoom = room;
      var left = function () { return self.lkRoom !== room; };
      // A device the browser hands over once the widget has left (its prompt
      // answered after the hang-up) is closed at once: every way the client
      // opens one goes through createTracks, and it would hold it for 15 s.
      var lp = room.localParticipant, open = lp.createTracks;
      if (open) lp.createTracks = function (o) {
        return open.call(lp, o).then(function (tracks) {
          if (left()) tracks.forEach(function (t) { t.stop(); });
          return tracks;
        });
      };
      self._attachedTracks = self._attachedTracks || {};
      var micOff = self._off('audio');
      var wantVideo = ((self.call && self.call.call_type === 'video') || self.formData.call_type === 'video') && !self._off('video');
      var SRC = (LK.Track && LK.Track.Source) || {};
      var pre = precaptureMedia(room, !micOff, wantVideo);
      self._pre = pre;
      var RE = LK.RoomEvent || {};
      // The events of a room the widget has left (a cancel, a reset) change nothing.
      var on = function (name, fn) {
        room.on(RE[name] || name[0].toLowerCase() + name.slice(1), function (a, b, c) { if (self.lkRoom === room) fn(a, b, c); });
      };
      // E6: the operator is in the room: the ring stops (a resumed call's
      // ring; a transfer's hold stops with the transfer, E19).
      var joined = function () {
        self._opJoined = true;
        if (!self.transferring) Ringback.stop();
      };
      // Somebody left, or the room closed. The server is asked first: the
      // call's end or a transfer shows as such, never as a failure before
      // it. `status` shows once it has answered (or did not, within 2 s)
      // with the call still on in this room, unless a failure with words of
      // its own came meanwhile (a room that could not be entered says that it
      // closed, then why).
      var ask = function (status, still) {
        var late, was = self.connectStatus, show = function () {
          if (!late) return;
          clearTimeout(late); late = 0;
          var is = self.connectStatus;
          if (self.lkRoom !== room || self.state !== STATES.IN_CALL || (is !== was && !MEDIA_ON.test(is)) || (still && !still())) return;
          self._media(status);
        };
        late = setTimeout(show, 2000);
        self.pollOnce().then(show, show);
      };
      on('Disconnected', function (reason) {
        // The visitor's identity joined again: the call goes on in another page.
        if (reason === 2 || reason === 'DUPLICATE_IDENTITY') { self._elsewhere(self._entered); return; }
        // The operator's hang-up closes the room (state first, room next).
        ask(/expired|token/i.test(reason) ? 'token_expired' : 'media_disconnected');
      });
      on('Reconnecting', function () {
        self._media('media_reconnecting');
      });
      on('Reconnected', function () {
        self._live(self._remoteCount > 0 ? 'in_call' : 'waiting_for_operator');
        if (self._remoteCount > 0) joined();
        self.render();
      });
      function attach(track, participant) {
        try {
          // A shown screen is no camera: the share module draws it (public/widget/runtime-share.js), also where the camera is hidden.
          if (track.source === 'screen_share') return;
          var sid = track.sid || track.trackSid || (participant && participant.identity) + ':' + track.kind;
          if (self._attachedTracks[sid]) return;
          // Workspace can hide the operator's camera from the visitor. We
          // still subscribe to the audio so the call is functional.
          if (track.kind === 'video') {
            if (self._of('capabilities').operator_video_visible === false) return;
          }
          var el = track.attach();
          el.autoplay = true;
          if (track.kind === 'video') el.playsInline = true;
          self._attachedTracks[sid] = el;
          self.render();
          if (track.kind === 'audio') {
            try {
              var ms = el.srcObject || (track.mediaStreamTrack ? new MediaStream([track.mediaStreamTrack]) : null);
              if (ms) self._startAudioMeter(ms);
            } catch (_) {}
          }
        } catch (_) {}
      }
      function attachAll(p) {
        try {
          (p.trackPublications || p.tracks).forEach(function (pub) {
            if (pub && pub.track) attach(pub.track, p);
          });
        } catch (_) {}
      }
      // The operator's microphone or camera went off or on: the presentation reads which.
      ['TrackMuted', 'TrackUnmuted'].forEach(function (name) { on(name, function () { self.render(); }); });
      on('TrackSubscribed', function (track, _pub, participant) { attach(track, participant); });
      on('TrackUnsubscribed', function (track) {
        try {
          delete self._attachedTracks[track.sid || track.trackSid];
          track.detach();
        } catch (_) {}
      });
      on('ParticipantConnected', function (p) {
        self._remoteCount = (self._remoteCount || 0) + 1;
        self._joinedSincePoll = true;
        self._live('operator_connected');
        // E19: the next operator is in: the transfer is over, their name applies.
        if (self.transferring) {
          self._endTransfer();
          self.operatorName = self._polledName || null;
        }
        joined();
        self.render();
        attachAll(p);
      });
      on('ParticipantDisconnected', function () {
        self._remoteCount = Math.max(0, (self._remoteCount || 1) - 1);
        if (self._remoteCount || self.transferring) return;
        // The last operator left: a transfer has its old operator leave too (E19).
        ask('operator_left', function () { return !self._remoteCount && !self.transferring; });
      });
      // E12: the visitor's own connection; LiveKit's `unknown` counts as none.
      on('ConnectionQualityChanged', function (q, p) {
        if (!p || (p !== room.localParticipant && !p.isLocal)) return;
        q = /^(excellent|good|poor|lost)$/.test(q) ? q : null;
        if (q !== self.connectionQuality) { self.connectionQuality = q; self.render(); }
      });
      // After the microphone, on the first connect and on retryMicrophone()
      // (E13): the camera of a video call, the operators already in the
      // room, the live status.
      var afterMic = function () {
        if (!micOff) self.micOn = true;
        return (wantVideo ? publishEarlyOr(room, pre, 'video', SRC.Camera, left, function () {
          return room.localParticipant.setCameraEnabled(true);
        }).then(function (pub) {
          if (self.lkRoom === room) self._attachLocal(pub);
        }, function () {
          // E7: no camera: the call goes on with the microphone.
          if (self.lkRoom !== room) return;
          self.cameraDenied = true;
          self.error = self.t('camera_denied');
        }) : Promise.resolve()).then(function () {
          if (self.lkRoom !== room) return;
          var existing = [];
          try {
            room.remoteParticipants.forEach(function (p) { existing.push(p); });
          } catch (_) {}
          self._remoteCount = existing.length;
          existing.forEach(attachAll);
          if (existing.length) joined();
          self.connectStatus = existing.length ? 'in_call' : 'waiting_for_operator';
          if (wantVideo) self.camOn = !self.cameraDenied;
          self.render();
        });
      };
      self._afterMic = afterMic;
      // Without an open microphone some browsers hold the operator's sound
      // back until a gesture (LiveKit says so); opening one starts it too.
      if (micOff) onGesture(['pointerup', 'keydown'], function () {
        if (!left() && room.canPlaybackAudio === false) room.startAudio().catch(noop);
      });
      room.connect(connect.server_url, info.token, relayOptions(info)).then(function () {
        if (self.lkRoom !== room) { pre.dispose(); return; }
        return (micOff ? Promise.resolve() : publishEarlyOr(room, pre, 'audio', SRC.Microphone, left, function () {
          return room.localParticipant.setMicrophoneEnabled(true);
        })).then(function () { if (!left()) return afterMic(); }, function () {
          pre.dispose();
          if (self.lkRoom !== room) return;
          self._media('microphone_permission_denied', 'mic_denied');
        });
      }).catch(function (err) {
        pre.dispose();
        if (self.lkRoom !== room) return;
        var why = connectFailure(String(err && err.message || err));
        self._media(why[0], why[1]);
      });
    } catch (err) {
      self._media('room_connect_failed', 'err_try_again');
    }
  };

  /** E13: ask for the microphone again after the browser refused it. */
  CallCenterWidgetCtor.prototype.retryMicrophone = function () {
    var self = this, room = this.lkRoom, after = this._afterMic;
    if (!room || !after) return Promise.resolve();
    return room.localParticipant.setMicrophoneEnabled(true).then(function () {
      if (self.lkRoom !== room) return;
      self.error = null;
      return after();
    }).catch(function () {
      if (self.lkRoom !== room) return;
      self._media('microphone_permission_denied');
    });
  };

  /** The self-view of the local camera track (`pub`, else the participant's first video that is no shown screen). */
  CallCenterWidgetCtor.prototype._attachLocal = function (pub) {
    try {
      var track = pub && pub.track, lp = this.lkRoom.localParticipant;
      if (!track) {
        (lp.videoTrackPublications || lp.videoTracks).forEach(function (p) { if (p && p.track && p.source !== 'screen_share' && !track) track = p.track; });
      }
      if (track) {
        var lv = track.attach();
        lv.autoplay = true; lv.playsInline = true; lv.muted = true;
        this._localVideoEl = lv;
        this._localVideoTrack = track;
      }
    } catch (_) {}
  };

  CallCenterWidgetCtor.prototype._detachLocal = function () {
    try {
      if (this._localVideoTrack && this._localVideoEl) { this._localVideoTrack.detach(this._localVideoEl); }
    } catch (_) {}
    this._localVideoEl = this._localVideoTrack = null;
  };

  // (An answer that comes once the widget has left that room changes nothing.)
  CallCenterWidgetCtor.prototype.toggleMic = function () {
    var self = this, room = this.lkRoom, next = !this.micOn;
    if (!room) return;
    room.localParticipant.setMicrophoneEnabled(next).then(function () {
      if (self.lkRoom !== room) return;
      self.micOn = next; self._off('audio', !next); self.render();
    }, function () {
      // Refused (permission, device gone): the button keeps its state.
      self.render();
    });
  };
  CallCenterWidgetCtor.prototype.toggleCam = function () {
    var self = this, room = this.lkRoom, next = !this.camOn;
    if (!room) return;
    room.localParticipant.setCameraEnabled(next).then(function (pub) {
      if (self.lkRoom !== room) return;
      self.camOn = next; self._off('video', !next);
      if (next) {
        self._attachLocal(pub);
        // E7: the camera works after all.
        if (self.cameraDenied) {
          self.cameraDenied = false;
          if (self.error === self.t('camera_denied')) self.error = null;
        }
      } else {
        self._detachLocal();
      }
      self.render();
    }, function () {
      if (self.lkRoom !== room) return;
      // E7: turning the camera on was refused; the call goes on without it.
      if (next) { self.cameraDenied = true; self.error = self.t('camera_denied'); }
      self.render();
    });
  };
  CallCenterWidgetCtor.prototype.disconnectRoom = function () {
    if (this._pre) this._pre.dispose();
    this._pre = null;
    try { if (this.lkRoom) this.lkRoom.disconnect(); } catch (_) {}
    this.lkRoom = null;
    this._attachedTracks = {};
    this._remoteCount = 0;
    this._opJoined = this._joinedSincePoll = false;
    this.connectionQuality = null;
    this._endTransfer();
    this._detachLocal();
    this._stopAudioMeter();
  };

  /** The statuses of media that is up, or on its way. Any other is a failure screen: nothing rings or plays behind it. */
  var MEDIA_ON = /^(pending|token_ready|loading_media_client|connecting_media|media_reconnecting|waiting_for_operator|operator_connected|in_call)$/;

  /** The media's status shown, with the sentence of `key` when it has one. */
  CallCenterWidgetCtor.prototype._media = function (status, key) {
    this.connectStatus = status;
    if (!MEDIA_ON.test(status)) Ringback.stop();
    if (key) this.error = this.t(key);
    this.render();
  };

  /** The call's live status; a refused microphone keeps its screen (and its retry, E13) whoever joins. */
  CallCenterWidgetCtor.prototype._live = function (status) {
    if (this.connectStatus !== 'microphone_permission_denied') this.connectStatus = status;
  };

  /** E19: the transfer is over (joined, timed out, withdrawn, or the call ended). */
  CallCenterWidgetCtor.prototype._endTransfer = function () {
    clearTimeout(this._xferTimer);
    this._xferTimer = null;
    this.transferring = false;
  };

  CallCenterWidgetCtor.prototype._startAudioMeter = function (mediaStream) {
    if (!mediaStream || this._audioMeterStream === mediaStream) return;
    var self = this;
    try {
      var Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      if (!this._audioCtx) {
        this._audioCtx = new Ctx();
        try { this._audioCtx.addEventListener('statechange', function () { self._meterLive(); }); } catch (_) {}
      }
      if (this._audioCtx.state === 'suspended') { try { this._audioCtx.resume(); } catch (_) {} }
      try { this._audioSource && this._audioSource.disconnect(); } catch (_) {}
      this._audioSource = this._audioCtx.createMediaStreamSource(mediaStream);
      var meter = this._audioAnalyser = this._audioCtx.createAnalyser();
      meter.fftSize = 64;
      meter.smoothingTimeConstant = 0.75;
      this._audioSource.connect(meter);
      this._audioMeterStream = mediaStream;
      var levels = new Uint8Array(meter.frequencyBinCount);
      this._meterLive();
      if (this._audioRaf) cancelAnimationFrame(this._audioRaf);
      var loop = function () {
        self._audioRaf = requestAnimationFrame(loop);
        var bars = self._waveBars;
        if (!bars || !bars.length) return;
        meter.getByteFrequencyData(levels);
        var binStep = Math.max(1, Math.floor(levels.length / bars.length));
        for (var i = 0; i < bars.length; i++) {
          var pct = Math.max(0.16, Math.min(1, (levels[i * binStep] || 0) / 180));
          bars[i].style.transform = 'scaleY(' + pct.toFixed(3) + ')';
        }
      };
      loop();
    } catch (_) {}
  };

  /**
   * E20: the level bars follow the meter only while its context runs on a
   * remote stream (a suspended context, as after a restored call without a
   * gesture, writes only their floor); renders on a change.
   */
  CallCenterWidgetCtor.prototype._meterLive = function () {
    var live = !!(this._audioAnalyser && this._audioCtx && this._audioCtx.state === 'running');
    if (live !== this.audioMeterLive) { this.audioMeterLive = live; this.render(); }
  };

  CallCenterWidgetCtor.prototype._stopAudioMeter = function () {
    try { if (this._audioRaf) cancelAnimationFrame(this._audioRaf); } catch (_) {}
    try { this._audioSource && this._audioSource.disconnect(); } catch (_) {}
    this._audioRaf = this._audioSource = this._audioAnalyser = this._audioMeterStream = this._waveBars = null;
    this.audioMeterLive = false;
  };

  CallCenterWidgetCtor.prototype.resumeActiveCall = function () {
    var self = this, ac = this.bootstrap && this.bootstrap.active_call;
    if (!ac || !ac.call_id) return;
    // Not once the visitor has started something else meanwhile.
    var idle = function () { return !self.callId && (self.state === STATES.ONLINE || self.state === STATES.OFFLINE); };
    var go = function () {
      if (!idle()) return;
      self.open = true;
      self._enter(ac, true);
    };
    // This tab's own call goes on at once; a page of another tab asks first.
    var wait, bc = !this._ownSession() && this._tabs(ac.call_id, function (said) {
      if (said !== 'held' || !idle()) return;
      clearTimeout(wait);
      self._elsewhere(ac);
    });
    if (!bc) return go();
    wait = setTimeout(go, 250);
    bc.postMessage('ask');
  };

  // One call, several pages of the site open: LiveKit knows the visitor by
  // one identity per call, so one page holds it, the last that entered it.
  // The pages speak over a BroadcastChannel named by the call (`ask`: does a
  // page hold it? `held`; `take`: it goes on here; `free`: it is over), open
  // only while there is such a call. Without one, LiveKit's word that the
  // identity joined again does the same (connectMedia).
  CallCenterWidgetCtor.prototype._tabs = function (id, heard) {
    var bc = null;
    if (this._bc) this._bc.close();
    try { bc = new window.BroadcastChannel('ccw_call:' + id); } catch (_) {}
    if (bc) bc.onmessage = function (e) { heard(e.data); };
    return (this._bc = bc);
  };

  /** Call `a` goes on in another page: this one lets go of it, sends no cancel, and offers to continue it here (takeCall). */
  CallCenterWidgetCtor.prototype._elsewhere = function (a) {
    var self = this;
    this.heldCall = a;
    this.reset();
    this._tabs(a.call_id, function (said) {
      if (said !== 'free') return;
      self.heldCall = null;
      self.clearActiveSession();
      if (self.state === STATES.ONLINE && !self.isOnline()) self.state = STATES.OFFLINE;
      self.render();
      self.watchPresence();
    });
  };
  CallCenterWidgetCtor.prototype.takeCall = function () {
    if (this.heldCall) this._enter(this.heldCall, true);
  };

  /**
   * E4: a promise, settled when the widget has left the call (resolved also
   * without a call id, never rejected). A cancel that failed or got no JSON
   * back counts as answered; it is sent once more in the background 1.5 s
   * later with the call's own session, since the server reaps no abandoned
   * queued call (an unsent cancel rings an operator for nobody).
   */
  CallCenterWidgetCtor.prototype.cancelCall = function () {
    // A second press while the cancel is on its way leaves at once (a hung
    // request never traps the visitor) and sends nothing more.
    if (this._cancelDone) { this._cancelDone(); return Promise.resolve(); }
    var self = this, id = this.callId, sess = this.session;
    // E21: no call id yet (the start request on its way): home at once.
    if (!id) { this.reset(); return Promise.resolve(); }
    this._halt();
    this.callId = null;
    var done = this._cancelDone = function () {
      if (self._cancelDone !== done) return;
      self._cancelDone = null;
      if (self.endedCallId !== id) return;
      self.clearActiveSession();
      self.call = null;
      // If the call actually connected, go to ENDED so the visitor can rate.
      if (self.endedDuration > 0) {
        self.state = STATES.ENDED;
        self.render();
      } else {
        self.reset();
      }
    };
    return this._send(id, '/cancel', sess).then(done);
  };

  /**
   * POSTs call `id`'s cancel or rating (`what`) with its own session; settles
   * once answered, never rejects. A failed answer (no answer, not JSON, 5xx,
   * 429) is sent once more 1.5 s later (E4; also the call a cancelled start
   * request made, E21).
   */
  CallCenterWidgetCtor.prototype._send = function (id, what, sess, body) {
    var self = this;
    var send = function () {
      return self.api('/api/call-widget/calls/' + id + what, { method: 'POST', body: body, headers: { 'x-cc-session': sess } });
    };
    var retry = function () { setTimeout(function () { send().catch(noop); }, 1500); };
    return send().then(function (r) { if (r.status >= 500 || r.status === 429) retry(); }, retry);
  };

  /** The call's room, sound, polling and clocks stop; its id and its length stay for the rating screen. */
  CallCenterWidgetCtor.prototype._halt = function () {
    this.disconnectRoom();
    Ringback.stop();
    this.stopPolling(); this.stopTimer(); this.stopCallTimer();
    this.endedCallId = this.callId;
    this.endedDuration = this.callStartedAt ? Math.floor((Date.now() - this.callStartedAt) / 1000) : 0;
  };

  /** Leaves the call or the form for the home screen, or for the error screen with the sentence `why`. */
  CallCenterWidgetCtor.prototype.reset = function (why) {
    // E21: a start request still on its way is stale from now on.
    this._reqGen = (this._reqGen || 0) + 1;
    this._halt();
    this.clearActiveSession();
    this._forget();
    this.error = why || null;
    this.checkBooking();
    // The consent to a recording was for this call: the next one asks again.
    this.formData.consent = false;
    // An e-mail left half typed never waits behind a form that does not show it.
    if (badEmail(this.formData.email)) this.formData.email = '';
    this.state = why ? STATES.ERROR : this.isOnline() ? STATES.ONLINE : STATES.OFFLINE;
    this.render();
  };

  CallCenterWidgetCtor.prototype.openCallback = function () {
    var list = this._of('departments').callback || [];
    this.formData.department_id = (list.length === 1) ? list[0].id : '';
    this.formData.hp_company = '';
    this.callbackOpenedAt = Date.now();
    this.error = null; this.errorKey = null;
    this.state = STATES.CALLBACK;
    this.render();
  };

  // The server's refusals of a callback request and the widget's sentence for each.
  var CALLBACK_ERRORS = {
    department_channel_disabled: 'err_department', department_not_found: 'err_department', contact_required: 'err_contact_required',
    too_fast: 'err_too_fast', rate_limited_ip: 'err_rate_limited', feature_not_available: 'err_callback_unavailable',
    // A time the server refuses (not a bookable slot, out of range): pick another (E15).
    slot_unavailable: 'err_future_time', invalid_scheduled_for: 'err_future_time',
  };

  CallCenterWidgetCtor.prototype.submitCallback = function () {
    // Sent once: a second press while it is on its way sends nothing.
    if (this.callbackSending) return;
    var self = this, sent = null;
    // E15: the error's key travels with it (the form steps back to the time choice for err_future_time).
    var fail = function (key, vars) {
      // The visitor has left this form (reset): its answer says nothing where they are now.
      if (self.callbackSending !== sent) return;
      self.callbackSending = null;
      self.error = self.t(key, vars); self.errorKey = key; self.render();
    };
    this.error = null; this.errorKey = null;
    var policy = this._of('callback_policy');
    // Client-side cooldown guard (server still enforces).
    if (this.callbackCooldownUntil && Date.now() < this.callbackCooldownUntil) {
      return fail('err_wait_seconds', { n: Math.ceil((this.callbackCooldownUntil - Date.now()) / 1000) });
    }
    var email = this.formData.email = String(this.formData.email || '').trim();
    if (badEmail(email)) return fail('err_email');
    // Require contact if the platform demands it (a saved contact without one too: the server's rule).
    if (policy.require_contact && !email && !(this.formData.phone || '').trim()) return fail('err_contact_required');
    // Minimum message length.
    var minMsg = Number(policy.min_message_length || 0);
    if (minMsg > 0 && (this.formData.message || '').trim().length < minMsg) return fail('err_message_short', { n: minMsg });
    var scheduledIso = null;
    if (this.formData.callback_when === 'later' && this.formData.callback_scheduled_for) {
      var t = new Date(this.formData.callback_scheduled_for);
      if (isNaN(t.getTime()) || t.getTime() <= Date.now() - 60000) return fail('err_future_time');
      scheduledIso = t.toISOString();
    }
    var body = {
      name: this.formData.name || null,
      email: email || null,
      phone: this.formData.phone || null,
      subject: this.formData.subject || null,
      message: this.formData.message || null,
      channel: this.formData.callback_channel || 'audio',
      urgency: this.formData.callback_urgency || 'normal',
      scheduled_for: scheduledIso,
      page_url: cleanPageUrl(),
      department_id: this.formData.department_id || null,
      hp_company: this.formData.hp_company || '',
      form_opened_at: this.callbackOpenedAt || null,
    };
    sent = this.callbackSending = {};
    this.render();
    this.api('/api/call-widget/callbacks/request', { method: 'POST', body: body }).then(function (r) {
      var a = r.body || {};
      if (!r.ok) {
        var code = a.error;
        if (code === 'message_too_short') return fail('err_message_short', { n: Number(a.min) || 1 });
        if (code === 'cooldown_active') {
          var ra = Number(a.retry_after) || 60;
          self.callbackCooldownUntil = Date.now() + ra * 1000;
          return fail('err_cooldown', { n: ra });
        }
        // Any other refusal: the widget's own sentence, never the server's
        // `message` (English) or its code.
        return fail(own(CALLBACK_ERRORS, code) || 'err_failed');
      }
      // E11: a time booked stays on the launcher until then (the server's
      // echo when it sends one); "as soon as possible" books nothing.
      if (scheduledIso && a.callback_id) {
        self.setBooking({
          callbackId: String(a.callback_id),
          scheduled_for: typeof a.scheduled_for === 'string' && a.scheduled_for ? a.scheduled_for : scheduledIso,
          channel: (a.channel || body.channel) === 'video' ? 'video' : 'audio',
          urgency: (a.urgency || body.urgency) === 'urgent' ? 'urgent' : 'normal',
        });
      }
      if (policy.cooldown_seconds) {
        self.callbackCooldownUntil = Date.now() + Number(policy.cooldown_seconds) * 1000;
      }
      // Left meanwhile: only the booking and the wait before another one count.
      if (self.callbackSending === sent) {
        self.callbackSending = null;
        self.callbackId = a.callback_id;
        self.state = STATES.ENDED;
      }
      self.render();
    }, function () {
      // A network error or an answer that is not JSON (a 503 page): the
      // widget's own sentence, and the form stays for another try.
      fail('err_try_again');
    });
  };

  CallCenterWidgetCtor.prototype.render = function () {
    if (!this.root) return;
    var self = this;
    var theme = this._of('config').widget_theme || {};
    var context = {
      contractVersion: 1,
      root: this.root,
      theme: theme,
      controller: this,
      loadPanel: this.loadPanel || null,
      audio: Object.freeze({
        isActive: Ringback.isActive,
        isMuted: Ringback.isMuted,
        needsGesture: Ringback.needsGesture,
        setMuted: Ringback.setMuted,
        startFromGesture: Ringback.startFromGesture,
      }),
    };
    if (!this.presentation) return;
    if (!this.presentationInstance) {
      this.presentationInstance = this.presentation.mount(context);
    } else {
      this.presentation.update(this.presentationInstance, context);
    }
  };

  window.CallCenterWidget = new CallCenterWidgetCtor();
})();
