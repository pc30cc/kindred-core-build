import type { PluginGuide } from '../types';

const guide: PluginGuide = {
  benefits: [
    {
      title: 'Instagram mesajları tüm ekip için',
      body: 'Direkt mesajlar Gelen Kutusu’na düşer. Instagram şifresini paylaşmadan birkaç kişi aynı anda yanıtlayabilir.',
    },
    {
      title: 'Kimin kime yanıt verdiği belli olur',
      body: 'Gelen Kutusu her sohbetin kime atandığını ve hangi müşterinin hâlâ yanıt beklediğini gösterir.',
    },
    {
      title: 'Soru ve yardım makaleleri menüsü',
      body: 'Müşteriler birkaç düğmeyle Bilgi Bankanızdaki soruları ve makaleleri Instagram’ın içinde okur.',
    },
    {
      title: 'Yapay zekâ asistanının desteği',
      body: 'Planınızda yapay zekâ asistanı varsa önce onun yanıtlamasını, gerektiğinde sohbeti ekibe devretmesini seçebilirsiniz.',
    },
  ],
  requirements: [
    'Profesyonel bir Instagram hesabı: işletme (Business) veya içerik üreticisi (Creator). Facebook Sayfası gerekmez.',
    '[Meta for Developers](https://developers.facebook.com/) sitesine kayıtlı bir Facebook hesabı. Facebook’u İngilizce kullanmıyorsanız kurulum bitene kadar dilini İngilizce yapın; böylece düğme adları burada yazdığı gibi olur.',
    'Bir **Business portfolio** (işletme portföyü), yani işletmenizin Meta’daki hesabı. Yoksa [business.facebook.com](https://business.facebook.com/) adresini açın ve sol üst köşedeki menüden **Create a business portfolio** ile oluşturun.',
    'Web sitenizdeki gizlilik politikası ve kullanım koşulları sayfalarının adresleri. Meta ikisini de ister; gizlilik politikanızda, kişilerin verilerini nasıl sildirebileceği de yazmalıdır.',
    'Varsa bir bilgisayar; Meta’nın sayfalarıyla bu sayfa arasında birkaç değer kopyalamak telefonda zordur.',
    'Bu çalışma alanında sahip veya yönetici rolü.',
  ],
  steps: [
    {
      title: 'Instagram’da mesajlara erişime izin verin',
      body: [
        'Instagram uygulamasında profilinizi, ardından üstteki menüyü açın.',
        '**Messages and story replies** (Mesajlar ve hikâye yanıtları), ardından **Message controls** (Mesaj kontrolleri) bölümüne gidin.',
        '**Connected tools** (Bağlı araçlar) altında **Allow access to messages** (Mesajlara erişime izin ver) seçeneğini açın. Bu seçeneği görmüyorsanız devam edin ve belirteci oluşturduktan sonra yeniden bakın.',
      ],
    },
    {
      title: 'Meta’da uygulamanızı oluşturun',
      body: [
        'Buradaki uygulama, Meta’nın panelinde bağlantıya izin veren bir kayıttır; telefon uygulaması değildir. Kod yazmanız gerekmez.',
        '[My Apps](https://developers.facebook.com/apps) sayfasını açın, Facebook ile giriş yapın ve **Create App** düğmesine basın.',
        'Uygulamanın adını ve e-posta adresinizi yazın.',
        'Kullanım amaçları arasından **Manage messaging & content on Instagram** seçeneğini işaretleyin.',
        'İşletmenizin **Business portfolio** kaydını mutlaka seçin; seçmezseniz sonraki adımda gereken sekme görünmez. Son ekranda **Create app** düğmesine basın. Uygulamanın paneli açılır.',
      ],
    },
    {
      title: 'Erişim belirtecinin ayarını yapın',
      body: [
        'Uygulamanızda **Use cases**, ardından **Customize** bölümüne gidin ve **API setup with Unified login** sekmesini açın.',
        '**Create new configuration** düğmesine basın ve belirteç türü olarak **System-user access token** seçin.',
        'Süre için **Never** seçeneği varsa onu seçin. Yalnızca 60 gün varsa süre dolmadan yeni bir belirteç oluşturup **Bağlantı** bölümünde girin; aksi hâlde bağlantı durur.',
        '`instagram_basic` ve `instagram_manage_messages` izinleri seçili olmalıdır. Değilse **Edit permissions** ile ekleyin. Sonra kaydedin.',
        '**Redirect URL** isterse web sitenizin https ile başlayan adresini yazın.',
      ],
    },
    {
      title: 'Instagram hesabınızı uygulamaya ekleyin',
      body: [
        'Uygulamanın menüsünde **App roles**, ardından **Roles** bölümüne gidin ve **Add People** düğmesine basın. **Instagram Tester** seçin, işletmenizin Instagram kullanıcı adını yazın ve **Add** düğmesine basın.',
        'Aynı hesapla [Instagram’ın web sitesine](https://www.instagram.com/) giriş yapın ve **Settings** (Ayarlar), **Website permissions** (İnternet sitesi izinleri), ardından **Apps and websites** (Uygulamalar ve internet siteleri) bölümüne gidin.',
        '**Tester invites** (Test kullanıcısı davetleri) sekmesinde daveti kabul edin.',
      ],
    },
    {
      title: 'Belirteci ve hesap kimliğini kopyalayın',
      body: [
        '**API setup with Unified login** sekmesine dönün, **Generate token** düğmesine basın ve girişi tamamlayın. Reklam hesabı (**Ad account**) isterse o adımı atlayabilirsiniz.',
        'Belirteci hemen kopyalayın ve işiniz bitene kadar saklayın; bir daha gösterilmez.',
        'Instagram hesap kimliğini de kopyalayın; `1784` ile başlayan bir sayıdır.',
      ],
    },
    {
      title: '**App secret** değerini kopyalayın ve uygulamayı yayınlayın',
      body: [
        'Uygulamanın menüsünde **App settings**, ardından **Basic** sayfasına gidin.',
        '**App secret** yanındaki **Show** düğmesine basın ve değeri kopyalayın. Gelen her mesajın gerçekten Meta’dan geldiğini bu değerle doğrularız.',
        'Aynı sayfada şunları doldurup kaydedin: **Privacy Policy URL** (gizlilik politikası), **Terms of Service URL** (kullanım koşulları), **User data deletion** (veri silme), **App icon** (simge; 1024 × 1024 piksel, kare) ve **Category** (kategori).',
        '**User data deletion** için **Data deletion instructions URL** seçeneğini seçin. Gizlilik politikanız verilerin nasıl silineceğini anlatıyorsa onun adresi yeterlidir.',
        'Uygulamanın menüsünde **Publish** sayfasını açın, listede kalanları tamamlayın ve **Go live** (bazı ekranlarda **Publish**) düğmesine basın. Uygulama yayınlanana kadar Meta, müşterilerin mesajlarını göndermez.',
      ],
    },
    {
      title: 'Değerleri buraya girin',
      body: [
        'Eklentiyi henüz kurmadıysanız önce bu sayfanın üstündeki **Kur** düğmesine basın. Sonra hesap kimliğini, erişim belirtecini ve **App secret** değerini bu sayfaya girin. **Facebook Sayfa kimliği** alanını boş bırakın.',
        '**Bağla** düğmesine basın. Birkaç saniye sonra bu sayfada bağlantının kurulduğunu ve kalan adımları görürsünüz.',
      ],
      slot: 'connect',
    },
    {
      title: 'Gelen mesajların adresini Meta’ya verin',
      body: [
        'Meta’daki uygulamanızda **Use cases**, ardından **Customize** bölümüne gidin ve **API setup with Unified login** sekmesinde **Configure webhooks** bölümünü açın.',
        'Geri çağırma adresini ve doğrulama belirtecini bu sayfadan kopyalayıp **Callback URL** ve **Verify token** alanlarına yapıştırın.',
        '**Verify and save** düğmesine basın. Ardından Meta’daki aynı sayfada `messages` ve `messaging_postbacks` alanlarını açın; `messages` açık değilse hiçbir mesaj gelmez.',
      ],
      slot: 'webhook',
    },
    {
      title: 'Başka bir hesaptan deneyin',
      body: [
        'Başka bir Instagram hesabından işletmenize direkt mesaj gönderin.',
        'Mesaj **Gelen Kutusu**’nda görünmeli. Oradan yanıtlayın ve yanıtın Instagram’a ulaştığını kontrol edin.',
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
    'Hesap bağlı kalır; ayarlarınız ve önceki sohbetler de durur. Yeniden açtığınızda eskisi gibi çalışır; tekrar bağlamanız gerekmez.',
  ],
  remove: [
    'Instagram hesabının bu çalışma alanıyla bağlantısı kesilir; erişim belirteci ve App secret sunucularımızdan silinir.',
    'Önceki sohbetler, mesajlar ve ayarlarınız kalır. Instagram’da da hiçbir şey silinmez.',
    'Meta’da oluşturduğunuz uygulama kalır. Artık gerekmiyorsa [My Apps](https://developers.facebook.com/apps) sayfasından silin.',
  ],
  limits: [
    'Önce müşterinin yazması gerekir ve son mesajından sonra 24 saat içinde yanıt verebilirsiniz. Bu Instagram’ın kuralıdır.',
    'Yalnızca bire bir direkt mesajlar gelir. Yorumlar, grup sohbetleri ve tepkiler Gelen Kutusu’na gelmez.',
    'Müşteriden metin ve 25 MB’a kadar fotoğraf, ses, video ve PDF gelir. Word, Excel ve zip dosyaları gelmez; sohbette yalnızca müşterinin bir dosya gönderdiği yazar.',
    'Müşterinin adı ve kullanıcı adı, ilk mesajından kısa bir süre sonra görünür. Instagram bunları bize vermezse siz **Kişiler** bölümünde bir ad yazana kadar müşteri adsız kalır.',
    'Müşterinin paylaştığı gönderi, gönderideki görsel veya video olarak gelir. Hikâye ise yalnızca bağlantı olarak gelir, çünkü Instagram saklanmasına izin vermez; hikâye bitince bu bağlantı artık açılmaz.',
    'Gelen Kutusu’ndan 8 MB’a kadar JPG veya PNG görsel ve 25 MB’a kadar PDF gönderebilirsiniz.',
    'Instagram uzun mesajları kabul etmez. Yaklaşık 1.000 karakterden uzun bir yanıt, art arda birkaç mesaj olarak gider.',
    'Bir çalışma alanına bir Instagram hesabı bağlanır ve bir hesap yalnızca bir çalışma alanında çalışır.',
  ],
  privacy: [
    'Yazan herkesin adı, kullanıcı adı, Instagram kimliği ve profil fotoğrafı, mesajları ve dosyalarıyla birlikte bu çalışma alanında saklanır.',
    'Instagram şifrenizi bize hiçbir zaman vermezsiniz. Erişim yalnızca kendi oluşturduğunuz ve istediğiniz an iptal edebileceğiniz bir belirteçle olur.',
    'Erişim belirteci ve App secret şifrelenir ve bir daha kimseye gösterilmez.',
  ],
  problems: [
    {
      title: 'Belirtecin başka bir yolla oluşturulduğu yazıyor',
      body: 'Belirteç **API setup with Instagram login** sekmesinden alınmıştır. **API setup with Unified login** sekmesini açın, belirteci orada oluşturup yeniden girin.',
    },
    {
      title: 'Belirteç kabul edilmiyor ya da bir süre sonra çalışmıyor',
      body: 'Bir kısmı eksiktir, süresi dolmuş ya da iptal edilmiştir veya `instagram_manage_messages` izni yoktur. Yeni bir belirteç oluşturun ve **Bağlantı** bölümünde **Yeni bilgileri gir** düğmesiyle girin. Orada bütün değerleri yeniden yazarsınız.',
    },
    {
      title: 'Gelen Kutusu’na hiç mesaj gelmiyor',
      body: 'Şunları kontrol edin: eklenti açık mı, Instagram uygulamasında **Allow access to messages** açık mı (şifre değişince bazen kendiliğinden kapanır), uygulama yayınlandı mı, `messages` alanı açık mı ve **App secret** doğru mu. Ardından **Bağlantı** bölümünde **Bağlantıyı kontrol et** düğmesine, sorun gösterirse **Onar** düğmesine basın.',
    },
    {
      title: 'Yanıtlar deneme hesabına gidiyor, normal müşterilere gitmiyor',
      body: 'Meta, uygulamanıza henüz tam mesajlaşma izni vermemiştir. Meta’nın panelinde `instagram_manage_messages` izni için **App Review** başvurusu yapın.',
    },
    {
      title: 'Yanıtınız gönderilmiyor',
      body: 'Nedeni Gelen Kutusu’nda o mesajın altında yazar. Genellikle müşterinin son mesajının üzerinden 24 saatten fazla geçmiştir; yeniden yazdığında yanıt verebilirsiniz. Yeni yazdıysa hesabınızı engellemiş olabilir.',
    },
    {
      title: '**API setup with Unified login** sekmesini görmüyorsunuz',
      body: 'Uygulamanız bir işletme portföyüne (**Business portfolio**) bağlı değildir. Meta’daki uygulamanızda **App settings**, ardından **Basic** sayfasına gidin ve **Business portfolio ownership** bölümünde işletme portföyünüzü ekleyin.',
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
      body: 'Hayır. Burada yalnızca bağladıktan sonra gelen mesajları görürsünüz. Önceki sohbetler Instagram uygulamasında kalır.',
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
      body: 'Kapatmak geçicidir: bağlantı kalır ama hiçbir şey alınmaz ve gönderilmez. Bağlantıyı kesmek belirteci siler; böylece başka bir hesap bağlayabilirsiniz. Kaldırmak aynısını yapar ve eklentiyi de bu çalışma alanından çıkarır. Üçünde de sohbetleriniz ve ayarlarınız kalır.',
    },
  ],
};

export default guide;
