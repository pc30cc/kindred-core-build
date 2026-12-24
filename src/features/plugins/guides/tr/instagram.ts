import type { PluginGuide } from '../types';

const guide: PluginGuide = {
  benefits: [
    {
      title: 'Instagram mesajları tüm ekip için',
      body: 'Direkt mesajlar Gelen Kutusu’na düşer. Instagram parolasını paylaşmadan birkaç kişi aynı anda yanıtlayabilir.',
    },
    {
      title: 'Kimin kime yanıt verdiği belli olur',
      body: 'Gelen Kutusu her sohbetin kime atandığını ve hangi müşterinin hâlâ yanıt beklediğini gösterir.',
    },
    {
      title: 'Soru ve yardım yazıları menüsü',
      body: 'Müşteriler birkaç düğmeyle Bilgi Bankanızdaki soruları ve yazıları Instagram’ın içinde okur.',
    },
    {
      title: 'Yapay zekâ asistanının desteği',
      body: 'Planınızda yapay zekâ asistanı varsa önce onun yanıtlamasını, gerektiğinde sohbeti ekibe devretmesini seçebilirsiniz.',
    },
  ],
  requirements: [
    'Profesyonel bir Instagram hesabı (Business veya Creator). Facebook Sayfası gerekmez.',
    '[Meta for Developers](https://developers.facebook.com/) sitesine kayıtlı bir Facebook hesabı ve Meta’da bir **Business portfolio** (işletme portföyü).',
    'Web sitenizdeki gizlilik politikası ve kullanım koşulları sayfalarının adresleri. Meta, uygulamayı yayınlamak için bunları ister.',
    'Bu çalışma alanında sahip veya yönetici rolü.',
  ],
  steps: [
    {
      title: 'Instagram’da mesajlara erişime izin verin',
      body: [
        'Instagram uygulamasında profilinizi, ardından üstteki menüyü açın.',
        '**Messages and story replies** (Mesajlar ve hikâye yanıtları), ardından **Message controls** (Mesaj kontrolleri) bölümüne gidin.',
        '**Connected tools** (Bağlı araçlar) altında **Allow access to messages** (Mesajlara erişime izin ver) seçeneğini açın.',
      ],
    },
    {
      title: 'Meta’da uygulamanızı oluşturun',
      body: [
        '[My Apps](https://developers.facebook.com/apps) sayfasını açın, Facebook ile giriş yapın ve **Create App** düğmesine basın.',
        'Kullanım amacı olarak **Manage messaging & content on Instagram** seçeneğini seçin.',
        'İşletmenizin **Business portfolio** kaydını mutlaka seçin. Seçmezseniz sonraki adımda gereken sekme görünmez.',
      ],
    },
    {
      title: 'Erişim belirtecinin ayarını yapın',
      body: [
        'Uygulamanızda **Use cases**, ardından **Customize** bölümüne gidin ve **API setup with Unified login** sekmesini açın.',
        '**Create new configuration** düğmesine basın. Belirteç türü olarak **System-user access token**, süre olarak **Never** seçin.',
        '`instagram_basic` ve `instagram_manage_messages` izinlerinin seçili olduğundan emin olun ve kaydedin.',
      ],
    },
    {
      title: 'Instagram hesabınızı uygulamaya ekleyin',
      body: [
        'Uygulamanın menüsünde **App roles** bölümünü açın ve işletmenizin Instagram hesabını **Instagram Tester** olarak ekleyin.',
        'Aynı hesapla [Instagram’ın web sitesine](https://www.instagram.com/) giriş yapın ve **Settings**, **Website permissions**, ardından **Apps and websites** bölümüne gidin.',
        '**Tester invites** sekmesinde daveti kabul edin.',
      ],
    },
    {
      title: 'Belirteci, hesap kimliğini ve **App secret** değerini kopyalayın',
      body: [
        '**API setup with Unified login** sekmesine dönün, **Generate token** düğmesine basın ve girişi tamamlayın.',
        'Belirteci hemen kopyalayın; bir daha gösterilmez.',
        'Instagram hesap kimliğini de kopyalayın. Şununla başlayan bir sayıdır: `1784`',
        '**App settings**, ardından **Basic** sayfasına gidin, **App secret** yanındaki **Show** düğmesine basın ve değeri kopyalayın.',
      ],
    },
    {
      title: 'Değerleri buraya girin',
      body: [
        'Hesap kimliğini, erişim belirtecini ve **App secret** değerini bu sayfaya girin. Facebook Sayfası kimliğini boş bırakın.',
        '**Bağla** düğmesine basın.',
      ],
      slot: 'connect',
    },
    {
      title: 'Gelen mesajların adresini Meta’ya verin',
      body: [
        '**API setup with Unified login** sekmesinde **Configure webhooks** bölümünü açın.',
        'Geri çağırma adresini ve doğrulama belirtecini bu sayfadan kopyalayıp **Callback URL** ve **Verify token** alanlarına yapıştırın ve onaylayın.',
        '`messages` ve `messaging_postbacks` alanlarını açın.',
      ],
      slot: 'webhook',
    },
    {
      title: 'Uygulamayı yayınlayın',
      body: [
        '**App settings**, ardından **Basic** sayfasına gidin; gizlilik politikası ve kullanım koşulları adreslerini, simgeyi ve kategoriyi doldurun.',
        '**Publish** bölümüne gidin, listede kalanları tamamlayın ve uygulamayı yayınlayın. O zamana kadar Meta bize mesaj göndermez.',
      ],
    },
    {
      title: 'Başka bir hesaptan deneyin',
      body: [
        'Başka bir Instagram hesabından işletmenize direkt mesaj gönderin.',
        'Mesaj **Gelen Kutusu** içinde görünmeli. Oradan yanıtlayın ve yanıtın Instagram’a ulaştığını kontrol edin.',
      ],
    },
  ],
  check: [
    'Bu sayfanın üstünde **Etkin** durumunu, **Bağlantı** bölümünde de Instagram hesabınızı görürsünüz.',
    '**Bağlantı** bölümünde Meta’nın geri çağırma adresini doğruladığı yazar.',
    'Deneme mesajı Gelen Kutusu’na geldi ve yanıtınız Instagram’a ulaştı.',
  ],
  turnOff: [
    'Direkt mesajlar Gelen Kutusu’na gelmez ve buradan yanıt gitmez; ne ekipten ne de yapay zekâ asistanından. Instagram’ın kendisi her zamanki gibi çalışır.',
    'Bu sürede gelen mesajlar yalnızca Instagram uygulamasında kalır ve yeniden açtığınızda da buraya gelmez.',
    'Hesap bağlı kalır; ayarlarınız ve önceki sohbetler de durur. Açtığınızda, yeniden bağlamadan çalışır.',
  ],
  remove: [
    'Instagram hesabının bu çalışma alanıyla bağlantısı kesilir; erişim belirteci ve App secret sunucularımızdan silinir.',
    'Önceki sohbetler, mesajlar ve ayarlarınız kalır. Instagram’da da hiçbir şey silinmez.',
    'Meta’da oluşturduğunuz uygulama kalır. Artık gerekmiyorsa [My Apps](https://developers.facebook.com/apps) sayfasından silin.',
  ],
  limits: [
    'Önce müşterinin yazması gerekir ve son mesajından sonra 24 saat içinde yanıt verebilirsiniz. Bu Instagram’ın kuralıdır.',
    'Yalnızca bire bir direkt mesajlar gelir. Yorumlar, grup sohbetleri ve ifadeler Gelen Kutusu’na gelmez.',
    'Müşteriden metin ve 25 MB’a kadar fotoğraf, ses, video ve PDF gelir. Word, Excel ve zip dosyaları gelmez; sohbette yalnızca müşterinin bir dosya gönderdiği yazar.',
    'Müşterinin adı ve kullanıcı adı, ilk mesajından kısa bir süre sonra görünür. Instagram bunları bize vermezse siz **Kişiler** bölümünde bir ad yazana kadar müşteri adsız kalır.',
    'Müşterinin paylaştığı gönderi, kendi görseli veya videosu olarak gelir. Hikâye ise yalnızca bağlantı olarak gelir, çünkü Instagram saklanmasına izin vermez; hikâye bitince bağlantı da çalışmaz.',
    'Gelen Kutusu’ndan 8 MB’a kadar JPG veya PNG görsel ve 25 MB’a kadar PDF gönderebilirsiniz.',
    'Instagram uzun mesajları kabul etmez. Yaklaşık 1.000 karakterden uzun bir yanıt, art arda birkaç mesaj olarak gider.',
    'Bir çalışma alanına bir Instagram hesabı bağlanır ve bir hesap yalnızca bir çalışma alanında çalışır.',
  ],
  privacy: [
    'Yazan herkesin adı, kullanıcı adı, Instagram kimliği ve profil fotoğrafı, mesajları ve dosyalarıyla birlikte bu çalışma alanında saklanır.',
    'Instagram parolanızı bize hiçbir zaman vermezsiniz. Erişim yalnızca kendi oluşturduğunuz ve istediğiniz an iptal edebileceğiniz bir belirteçle olur.',
    'Erişim belirteci ve App secret şifrelenir ve bir daha kimseye gösterilmez.',
  ],
  problems: [
    {
      title: 'Belirtecin yanlış türde olduğu yazıyor',
      body: 'Belirteç **API setup with Instagram login** sekmesinden alınmıştır. **API setup with Unified login** sekmesini açın ve belirteci orada oluşturun.',
    },
    {
      title: 'Belirteç kabul edilmiyor ya da bir süre sonra çalışmıyor',
      body: 'Bir kısmı eksiktir, iptal edilmiştir ya da `instagram_manage_messages` izni yoktur. Yeni bir belirteç oluşturun ve **Bağlantı** bölümünde değiştirin.',
    },
    {
      title: 'Gelen Kutusu’na hiç mesaj gelmiyor',
      body: 'Şunlara bakın: eklenti açık mı, Instagram uygulamasında **Allow access to messages** açık mı (parola değişince bazen kendiliğinden kapanır), uygulama yayınlandı mı ve `messages` alanı açık mı. Ardından **Bağlantı** bölümünde bağlantıyı kontrol edin, sorun varsa onarın.',
    },
    {
      title: 'Yanıtlar deneme hesabına gidiyor, normal müşterilere gitmiyor',
      body: 'Meta, uygulamanıza henüz tam mesajlaşma izni vermemiştir. Meta’nın panelinde `instagram_manage_messages` izni için **App Review** başvurusu yapın.',
    },
    {
      title: 'Yanıtınız gönderilmiyor',
      body: 'Müşterinin son mesajının üzerinden 24 saatten fazla geçmiştir. Yeniden yazdığında yanıt verebilirsiniz.',
    },
    {
      title: '**API setup with Unified login** sekmesini görmüyorsunuz',
      body: 'Uygulama **Business portfolio** seçilmeden oluşturulmuştur. Yeni bir uygulama oluşturun ve oluştururken işletme portföyünüzü seçin.',
    },
  ],
  faq: [
    {
      title: 'Kişisel Instagram hesabıyla olur mu?',
      body: 'Hayır. Meta bu erişimi yalnızca profesyonel hesaplara verir. Hesabınızı Instagram uygulamasının ayarlarında ücretsiz olarak profesyonel hesaba çevirebilirsiniz.',
    },
    {
      title: 'Facebook Sayfam olması gerekir mi?',
      body: 'Hayır. Burada anlatılan yol için Facebook Sayfası gerekmez.',
    },
    {
      title: 'Yorumlar da Gelen Kutusu’na gelir mi?',
      body: 'Hayır, yalnızca direkt mesajlar gelir. Yorumları Instagram’ın kendisinde yanıtlayın.',
    },
    {
      title: 'Önceki direkt mesajlarım buraya gelir mi?',
      body: 'Hayır. Yalnızca bağladıktan sonra gelen mesajlar gelir. Önceki sohbetler Instagram uygulamasında kalır.',
    },
    {
      title: 'Instagram uygulamasından da yanıt verebilir miyim?',
      body: 'Evet, ancak Instagram’da yazdığınız yanıt Gelen Kutusu’nda görünmez. Bütün yanıtları tek yerden vermeniz daha iyidir.',
    },
    {
      title: 'Yapay zekâ asistanı Instagram’da da yanıt verir mi?',
      body: 'Planınızda varsa ve açıksa evet. **Mesajlar** bölümünde önce yapay zekâ asistanının mı yoksa yalnızca ekibin mi yanıtlayacağını seçersiniz.',
    },
    {
      title: 'Müşteriler menüyü nasıl açar?',
      body: '`/menu` yazarak. Önce yapay zekâ asistanı yanıtlıyorsa `/new` yazınca açılır. Menü kendiliğinden açılmaz; bunu Instagram biyografinizde veya bir yanıtta belirtin.',
    },
    {
      title: 'Kapatmak, bağlantıyı kesmek ve kaldırmak arasındaki fark nedir?',
      body: 'Kapatmak geçicidir: bağlantı kalır, yalnızca hiçbir şey alınmaz ve gönderilmez. Bağlantıyı kesmek belirteci siler; böylece başka bir hesap bağlayabilirsiniz. Kaldırmak aynısını yapar ve eklentiyi de bu çalışma alanından çıkarır. Üçünde de sohbetleriniz ve ayarlarınız kalır.',
    },
  ],
};

export default guide;
