/**
 * What went wrong with a plugin, and what to do about it. See ../en/errors.ts.
 */
import type { pluginsErrorsEn } from '../en/errors';

export const pluginsErrorsTr: typeof pluginsErrorsEn = {
  generic: {
    title: 'İşlem tamamlanamadı',
    body: 'Biraz sonra yeniden deneyin. Yine olmazsa destek ekibimizle iletişime geçin.',
  },
  network: {
    title: 'Servisimizden yanıt gelmedi',
    body: 'İnternet bağlantınızı kontrol edip yeniden deneyin.',
  },
  session_ended: {
    title: 'Oturumunuz sona erdi',
    body: 'Yeniden giriş yapıp işlemi tekrarlayın.',
  },
  not_allowed: {
    title: 'Bunu yalnızca sahip veya yönetici yapabilir',
    body: 'Bu çalışma alanının sahibinden ya da bir yöneticisinden yapmasını isteyin.',
  },
  rate_limited: {
    title: 'Kısa sürede çok fazla istek gönderildi',
    body: 'Birkaç dakika bekleyip yeniden deneyin.',
  },
  service_not_ready: {
    title: 'Bu bölüm bizim tarafımızda hazır değil',
    body: 'Değiştirmeniz gereken bir şey yok. Destek ekibimizle iletişime geçin, inceleyelim.',
  },

  unknown_plugin: {
    title: 'Bu eklenti bulunamadı',
    body: 'Eklentiler sayfasına dönüp listeden seçin.',
  },
  coming_soon: {
    title: '{{provider}} yakında geliyor',
    body: 'Henüz bağlanamıyor. Hazır olduğunda bu sayfadan kurabilirsiniz.',
  },
  disabled_by_platform: {
    title: '{{provider}} şu anda kullanılamıyor',
    body: 'Şimdilik bağlanamıyor. İhtiyacınız varsa destek ekibimizle iletişime geçin.',
  },
  maintenance_mode: {
    title: '{{provider}} bakımda',
    body: 'Üzerinde çalışıyoruz. Biraz sonra yeniden deneyin.',
  },
  not_installable: {
    title: '{{provider}} şu anda kurulamıyor',
    body: 'Şimdilik yeni bağlantı kurulamıyor. İhtiyacınız varsa destek ekibimizle iletişime geçin.',
  },
  not_configured: {
    title: '{{provider}} henüz bağlanmaya hazır değil',
    body: 'Bunu sizin değil, bizim tamamlamamız gerekiyor. İhtiyacınız varsa destek ekibimizle iletişime geçin.',
  },
  not_available_in_edition: {
    title: '{{provider}} burada sunulmuyor',
    body: 'Onun yerine listedeki diğer eklentilerden birini bağlayabilirsiniz.',
  },
  plan_locked: {
    title: '{{provider}} planınızda yok',
    body: 'Bu eklentiyi içeren bir plan seçin veya destek ekibimizle iletişime geçin.',
  },
  plan_unreadable: {
    title: 'Planınız şu anda okunamadı',
    body: 'Biraz sonra bu sayfayı yeniden açın. Planınız ve ayarlarınız değişmedi.',
  },
  plugin_paused: {
    title: '{{provider}} kapalı',
    body: 'Kapalıyken çalışmaz. Önce açın.',
  },
  not_connected: {
    title: '{{provider}} bağlı değil',
    body: 'Bu eklentinin sayfasından bağlayıp yeniden deneyin.',
  },

  invalid_token: {
    title: 'Belirteç kabul edilmedi',
    body: 'Genellikle bir kısmı eksiktir. Oluşturduğunuz yerden tamamını yeniden kopyalayın.',
  },
  invalid_credentials: {
    title: 'Değerlerden biri doğru görünmüyor',
    body: 'Her değeri yeniden kopyalayın ve doğru alana girdiğinizden emin olun.',
  },
  credential_rejected: {
    title: '{{provider}} erişimi artık geçerli değil',
    body: 'Belirteç veya anahtar, süresi dolduğu, değiştirildiği ya da iptal edildiği için artık çalışmıyor. Bağlantı bölümünde yeni bir belirteç girin veya yeniden giriş yapın.',
  },
  duplicate_account: {
    title: 'Bu hesap başka bir çalışma alanında bağlı',
    body: 'Önce oradaki bağlantısını kesin ya da buraya başka bir hesap bağlayın.',
  },
  different_account: {
    title: 'Bu, bağlı olan hesap değil',
    body: 'Başka bir hesap bağlamak için önce şimdikinin bağlantısını kesin. Önceki sohbetleriniz kalır.',
  },
  provider_unreachable: {
    title: '{{provider}} yanıt vermedi',
    body: 'Genellikle geçicidir. Birkaç dakika sonra yeniden deneyin.',
  },
  provider_refused: {
    title: '{{provider}} bu isteği kabul etmedi',
    body: 'Yalnızca tek bir müşteride oluyorsa sizi engellemiş olabilir. Değilse {{provider}} tarafında hesabınızın kısıtlanmadığını kontrol edin.',
  },
  payment_required: {
    title: '{{provider}} hesabınızda ödeme sorunu var',
    body: 'Meta mesajı bu yüzden göndermedi. WhatsApp Manager’da ödeme yönteminin etkin olduğunu, ödenmemiş fatura bulunmadığını ve vergi bilgilerinin tam olduğunu kontrol edin. Sorunu giderdikten sonra gönderimin yeniden başlaması 24 saati bulabilir; mesajı o zaman yeniden gönderin.',
  },
  account_restricted: {
    title: 'Meta, {{provider}} hesabınızı kısıtladı',
    body: 'Kısıtlama kalkana kadar hiçbir mesaj gönderilmez. Nedeni ve inceleme isteme düğmesi Business Support Home sayfasındadır (Meta Business Suite, “All tools” bölümü).',
  },
  name_not_approved: {
    title: 'Meta bu numaranın görünen adını henüz onaylamadı',
    body: 'Onaylanana kadar bu numaradan mesaj gitmez. WhatsApp Manager’da “Phone numbers” bölümünde adın durumuna bakın; Meta kabul etmediyse adı düzeltin.',
  },
  country_not_reached: {
    title: 'Meta, bu müşterinin ülkesine yazmanıza izin vermiyor',
    body: 'Bu sınır beklemekle kalkmaz. Müşteriye telefon veya e-posta gibi başka bir yoldan yanıt verin.',
  },
  test_number_only: {
    title: 'Meta’nın deneme numarası bu müşteriye yazamaz',
    body: 'Deneme numarası yalnızca Meta’daki kendi listesinde bulunan numaralara yazar. Gerçek işletme numaranızı Meta’ya ekleyin ve deneme numarasının yerine onu bağlayın.',
  },
  webhook_failed: {
    title: '{{provider}} mesajlarını almaya başlayamadık',
    body: 'Biraz sonra yeniden deneyin. Hesap zaten bağlıysa Bağlantı bölümünde “Onar” düğmesine basın.',
  },
  webhook_delete_failed: {
    title: 'Bağlantı burada kesildi, {{provider}} ise onaylamadı',
    body: 'Bir şey yapmanız gerekmez. Buraya artık mesaj gelmez.',
  },
  webhook_not_confirmed: {
    title: 'Geri çağırma adresi Meta’da henüz kayıtlı değil',
    body: 'Kaydedilene kadar mesaj gelmez. Adresi ve doğrulama belirtecini Bağlantı bölümünden kopyalayıp Meta’daki uygulamanıza girin.',
  },
  invalid_signature: {
    title: 'App secret, Meta’daki uygulamanızla eşleşmiyor',
    body: 'Mesajlar bu yüzden kabul edilmiyor. App secret değerini uygulamanızın Basic ayarlarından kopyalayın, sonra Bağlantı bölümünde “Yeni bilgileri gir” düğmesine basın. Orada belirteci de yeniden girersiniz.',
  },
  operation_in_flight: {
    title: 'Önceki işlem hâlâ sürüyor',
    body: 'Bir dakika bekleyip yeniden deneyin.',
  },
  operation_abandoned: {
    title: 'İşlem yarım kaldı',
    body: 'Yeniden deneyin. Yine olmazsa destek ekibimizle iletişime geçin.',
  },
  worker_pending: {
    title: 'Bu işlem her zamankinden uzun sürüyor',
    body: 'Kendiliğinden sürüyor; bir iki dakika sonra buraya yeniden bakın.',
  },
  channels_worker_offline: {
    title: 'Bağlantı servisimiz yanıt vermiyor',
    body: 'Sorun bizim tarafımızda. Birkaç dakika sonra yeniden deneyin, yine olmazsa destek ekibimizle iletişime geçin.',
  },
  delivery_failed: {
    title: 'Bu mesaj müşteriye ulaşmadı',
    body: 'Son mesajının üzerinden 24 saatten fazla geçmiş olabilir ya da artık sizden mesaj almıyordur. Yeniden yazdığında yanıtlayın.',
  },
  file_not_accepted: {
    title: '{{provider}} bu dosyayı kabul etmedi',
    body: 'Dosyayı en fazla 5 MB’lık JPG veya PNG görsel ya da en fazla 25 MB’lık PDF olarak gönderin.',
  },

  permission_missing: {
    title: 'Belirteçte bir izin eksik',
    body: 'Kılavuzda adı geçen izinlerle yeni bir belirteç oluşturun ve diğer değerlerle birlikte bu eklentinin sayfasına girin.',
  },
  account_not_subscribed: {
    title: 'Meta bu hesabın mesajlarını henüz göndermiyor',
    body: 'Bağlantı bölümünde “Onar” düğmesine basın. Düzelmezse belirtecin bu hesaba erişimi olduğunu kontrol edin.',
  },
  number_not_registered: {
    title: 'Bu numara henüz kayıtlı değil',
    body: 'Altı haneli bir PIN yazıp yeniden bağlayın, kaydı biz yapalım. Numaranın zaten bir PIN’i varsa onu yazın.',
  },
  number_not_verified: {
    title: 'Bu numara Meta’da doğrulanmamış',
    body: 'Meta’nın panelinde SMS veya aramayla gelen kodla doğrulayın, sonra burada yeniden bağlayın.',
  },
  registration_pin_invalid: {
    title: 'Bu PIN kabul edilmedi',
    body: 'Numaranın zaten bir PIN’i var. Onu yazın ya da WhatsApp Manager içinde değiştirip yeniden deneyin.',
  },
  registration_rate_limited: {
    title: 'Meta bu numaranın kaydını geçici olarak durdurdu',
    body: 'Çok fazla deneme yapıldı. 72 saate kadar bekleyin, sonra doğru PIN ile yeniden bağlayın.',
  },
  registration_failed: {
    title: 'Numara Meta’ya kaydedilemedi',
    body: 'Meta’nın panelinde doğrulandığını ve WhatsApp uygulamasında etkin olmadığını kontrol edin. Sonra yeniden deneyin.',
  },
  instagram_login_token: {
    title: 'Bu belirteç başka bir yolla oluşturulmuş',
    body: 'Meta’daki uygulamanızda “API setup with Unified login” sekmesini açın, orada yeni bir belirteç oluşturup onu girin.',
  },
  x_dm_permission_missing: {
    title: 'X uygulamanızın gerekli erişimi yok',
    body: 'Uygulama ayarlarında “Read and write and Direct message” seçeneğini seçip kaydedin. Uygulamanın X konsolunda “Pay-per-use” paketinde ve “Production” ortamında olduğundan da emin olun. Sonra X ile yeniden giriş yapın.',
  },
  x_credits_exhausted: {
    title: 'X krediniz bitti',
    body: 'X konsolunda “Billing” bölümünden kredi alın veya harcama sınırını yükseltin. Ardından mesajlar en geç on dakika içinde yeniden gelir.',
  },
  x_poll_failed: {
    title: 'X’teki yeni mesajlar okunamadı',
    body: 'Genellikle geçicidir, denemeyi sürdürüyoruz. Düzelmezse Bağlantı bölümünde “Bağlantıyı kontrol et” düğmesine basın.',
  },
  x_message_refused: {
    title: 'X bu mesajı kabul etmedi',
    body: 'X’in güvenlik denetimi metni reddetti; nedeni çoğunlukla içindeki bir bağlantıdır. Metni değiştirin veya bağlantıyı çıkarın ve yeniden gönderin.',
  },
  x_recipient_refused: {
    title: 'Bu kişi sizden mesaj kabul etmiyor',
    body: 'Direkt mesajlarını kapatmış veya hesabınızı engellemiş olabilir. Yeniden yazdığında yanıtlayın.',
  },

  x_app_rejected: {
    title: 'X, uygulamanızın bilgilerini kabul etmedi',
    body: 'Client ID ve Client Secret değerlerini yeniden kopyalayın. X uygulamanızdaki geri dönüş adresinin bu sayfadakiyle birebir aynı olduğunu kontrol edin.',
  },
  x_access_denied: {
    title: 'X’in sayfasında erişim onaylanmadı',
    body: 'Bağlanmak için erişimi orada onaylamanız gerekir. Hazır olduğunuzda yeniden başlayın.',
  },
  x_sign_in_expired: {
    title: 'X ile giriş süresi doldu',
    body: 'Giriş 15 dakika içinde ve aynı tarayıcıda tamamlanmalı. Bu sayfadan yeniden başlayın.',
  },
  x_access_withdrawn: {
    title: 'X hesabına erişim geri alınmış',
    body: 'Bağlantı bölümünde X ile yeniden giriş yapın. Sohbetleriniz ve ayarlarınız duruyor.',
  },
  x_keys_retiring: {
    title: 'Bu hesap X’in eski anahtarlarıyla bağlı',
    body: 'X bu anahtarları 31 Mart 2027’de kapatacak. Ondan önce Bağlantı bölümünde X ile giriş yapın.',
  },

  mail_auth_failed: {
    title: '{{provider}} girişi kabul edilmedi',
    body: 'Yeniden giriş yapın ve bütün adımları sonuna kadar tamamlayın.',
  },
  mail_access_denied: {
    title: '{{provider}} erişimi onaylanmadı',
    body: 'Posta kutusu yalnızca sizin onayınızla bağlanır. Hazır olduğunuzda yeniden başlayıp erişimi onaylayın.',
  },
  mail_admin_blocked: {
    title: 'Kuruluşunuz bu bağlantıya izin vermiyor',
    body: 'Bu hesabı bir şirket veya okul yönetiyor. Yöneticisinden uygulamamıza izin vermesini isteyin ya da başka bir posta kutusu bağlayın.',
  },
  mail_link_expired: {
    title: 'Giriş süresi doldu',
    body: 'Giriş 15 dakika içinde ve aynı tarayıcıda tamamlanmalı. Bu sayfadan yeniden başlayın.',
  },
  mail_permission_missing: {
    title: 'İzinlerden biri verilmedi',
    body: 'E-postaları okumak ve göndermek için iki izin de gerekir. Yeniden giriş yapın ve iki kutuyu da işaretleyin.',
  },
  mail_token_revoked: {
    title: '{{provider}} erişimi geri alınmış',
    body: 'Genellikle şifre değişince veya erişim kaldırılınca olur. Posta kutusunu burada açmak için yeniden giriş yapın.',
  },
  mail_account_in_use: {
    title: 'Bu posta kutusu başka bir çalışma alanında bağlı',
    body: 'Önce oradaki bağlantısını kesin ya da buraya başka bir posta kutusu bağlayın.',
  },
  mail_provider_error: {
    title: '{{provider}} düzgün yanıt vermedi',
    body: 'Genellikle geçicidir. Birkaç dakika sonra yeniden deneyin.',
  },
  mail_watch_failed: {
    title: 'Yeni e-posta bildirimleri gelmiyor',
    body: 'E-postalarınız duruyor, E-posta Kutusu’nu açtığınızda görürsünüz. Denemeyi sürdürüyoruz; düzelmezse “Yeniden bağlan” düğmesine basın.',
  },
  mail_poll_failed: {
    title: 'Yeni {{provider}} e-postaları geç geliyor',
    body: 'Bir süredir bu posta kutusunu kontrol edemiyoruz. Denemeyi sürdürüyoruz; birkaç saat içinde düzelmezse “Yeniden bağlan” düğmesine basın.',
  },
  mail_send_failed: {
    title: 'E-posta gönderilemedi',
    body: 'Alıcının adresini ve eklerin boyutunu kontrol edip yeniden gönderin.',
  },
  mail_outcome_unknown: {
    title: 'Bu e-postanın gidip gitmediği belli değil',
    body: 'Yeniden göndermeden önce {{provider}} hesabınızdaki Gönderilenler klasörüne bakın. Orada yoksa yeniden gönderin.',
  },
  mail_attachment_unreadable: {
    title: 'Eklerden biri okunamadı',
    body: 'E-posta bu yüzden gönderilmedi. Dosyayı yeniden ekleyip gönderin.',
  },

  store_offline: {
    title: 'Siteniz yanıt vermedi',
    body: 'Sitenizin açıldığına ve adresinin https ile başladığına bakın. Açılıyorsa bir güvenlik duvarı veya güvenlik eklentisi bizi engelliyor olabilir. Sitenizi başka bir adrese taşıdıysanız eklentimizi sitenizin yönetim panelinden yeniden bağlayın.',
  },
  store_authentication_error: {
    title: 'Sitenizin bağlantı anahtarı kabul edilmedi',
    body: 'Genellikle eklentimiz yeniden kurulunca, yedekten dönülünce ya da sunucunuzun saati 5 dakikadan fazla kayınca olur. Önce sunucunun saatini kontrol edin, sonra sitenizin yönetim panelinden eklentimizi yeniden bağlayın.',
  },
  store_plugin_outdated: {
    title: 'Sitenizdeki eklentimiz eski',
    body: 'Son sürümü bu sayfadan indirin ve kılavuzdaki “Güncelleme” bölümünde anlatıldığı gibi sitenize yükleyin. Bağlantı korunur.',
  },
  store_plugin_inactive: {
    title: 'Eklentimiz sitenizde etkin değil',
    body: 'Sitenizin yönetim panelinde etkinleştirin, sonra burada “Bağlantıyı kontrol et” düğmesine basın.',
  },
  store_protocol_mismatch: {
    title: 'Sitenizdeki eklenti sürümü uyumlu değil',
    body: 'Son sürümü bu sayfadan indirin ve kılavuzdaki “Güncelleme” bölümünde anlatıldığı gibi sitenize yükleyin. Bağlantı korunur.',
  },
  store_stale_origin: {
    title: 'Sitenizin adresi değişmiş',
    body: 'Başka bir sitenin verisi görünmesin diye okumayı durdurduk. Bu sitenin yönetim panelinden eklentimizi yeniden bağlayın.',
  },
  store_invalid_response: {
    title: 'Sitenizin yanıtı okunamadı',
    body: 'Başka bir eklenti, önbellek veya güvenlik duvarı yanıtı değiştiriyor olabilir. Bunlara bakın ya da destek ekibimizle iletişime geçin. Sitenizi başka bir adrese taşıdıysanız eklentimizi sitenizin yönetim panelinden yeniden bağlayın.',
  },
  store_timeout: {
    title: 'Siteniz geç yanıt verdi',
    body: 'Birkaç dakika sonra yeniden deneyin. Sık oluyorsa barındırma şirketinizden sitenin hızına bakmasını isteyin.',
  },
  store_schema_unsupported: {
    title: 'WHMCS’inizin bazı bölümleri okunamıyor',
    body: 'Yapay zekâ asistanı okuyabildiği bölümlerden yanıt verir. WHMCS’i ve eklentimizi güncelleyin, sonra WHMCS’teki eklenti sayfamızda “Check connection” (Bağlantıyı kontrol et) düğmesine basın. Eklentiyi devre dışı bırakmayın: bu, bağlantıyı ve ayarlarını siler.',
  },
  store_switched_off: {
    title: 'Bağlantı sitenizde kapatılmış veya kesilmiş',
    body: 'Sitenizin yönetim panelinde eklentimizi açın, sonra burada “Bağlantıyı kontrol et” düğmesine basın. Zaten açıksa yeniden bağlayın.',
  },
  store_catalog_syncing: {
    title: 'Ürünlerinizi hâlâ okuyoruz',
    body: 'Biraz bekleyin. Bitene kadar yapay zekâ asistanı ürün ve sipariş sorularını yanıtlayamaz.',
  },
  store_check_rate_limited: {
    title: 'Bağlantı az önce kontrol edildi',
    body: 'Bir dakika bekleyip yeniden kontrol edin.',
  },
  store_sync_running: {
    title: 'Ürün eşitlemesi zaten sürüyor',
    body: 'Yeniden başlatmanız gerekmez, bitmesini bekleyin.',
  },
  store_catalog_too_large: {
    title: 'Mağazada çok fazla ürün var',
    body: 'Bir mağazadan en fazla 200.000 ürün tutabiliriz. Daha fazlasına ihtiyacınız varsa destekle iletişime geçin.',
  },
};
