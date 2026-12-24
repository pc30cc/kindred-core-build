import type { PluginGuide } from '../types';

const guide: PluginGuide = {
  benefits: [
    {
      title: 'WhatsApp numaranız tüm ekip için',
      body: 'İşletme numaranıza gelen mesajlar Gelen Kutusu’na düşer. Birkaç kişi aynı anda yanıtlayabilir, ortak bir telefon gerekmez.',
    },
    {
      title: 'Meta’nın resmî yoluyla',
      body: 'Bağlantı, Meta’nın kendi platformu olan WhatsApp Cloud API üzerinden kurulur. Numaranız ve WhatsApp hesabınız sizin adınıza kalır.',
    },
    {
      title: 'Soru ve yardım makaleleri menüsü',
      body: 'Müşteriler birkaç düğmeyle Bilgi Bankanızdaki soruları ve makaleleri WhatsApp’ın içinde okur.',
    },
    {
      title: 'Yapay zekâ asistanının desteği',
      body: 'Planınızda yapay zekâ asistanı varsa önce onun yanıtlamasını, gerektiğinde sohbeti ekibe devretmesini seçebilirsiniz.',
    },
  ],
  requirements: [
    'Meta’nın hizmet verdiği ülkelerde bir işletme ve müşteriler. Meta’ya göre Küba, İran, Kuzey Kore, Suriye, Kırım, Donetsk ve Luhansk’taki işletmeler WhatsApp Business Platform’u kullanamaz ve bu yolla gönderilen mesajlar oradaki kişilere ulaşmaz.',
    '[Meta for Developers](https://developers.facebook.com/) sitesine kayıtlı bir Facebook hesabı. Facebook’u İngilizce kullanmıyorsanız kurulum bitene kadar dilini İngilizce yapın; böylece düğme adları burada yazdığı gibi olur.',
    'Bir **Business portfolio** (işletme portföyü), yani işletmenizin Meta’daki hesabı. Yoksa [business.facebook.com](https://business.facebook.com/) adresini açın ve sol üst köşedeki menüden **Create a business portfolio** ile oluşturun.',
    'SMS veya arama alabilen ve WhatsApp ya da WhatsApp Business uygulamasında etkin olmayan bir numara. Etkinse önce uygulamanın içinden o numaranın hesabını silin; bu durumda telefondaki sohbetleri de silinir.',
    'Meta için bir ödeme yöntemi, örneğin kredi kartı. Mesajların ücretini biz değil, Meta alır.',
    'Web sitenizdeki gizlilik politikası ve kullanım koşulları sayfalarının adresleri. Meta ikisini de ister; gizlilik politikanızda, kişilerin verilerini nasıl sildirebileceği de yazmalıdır.',
    'Varsa bir bilgisayar; Meta’nın sayfalarıyla bu sayfa arasında birkaç değer kopyalamak telefonda zordur.',
    'Bu çalışma alanında sahip veya yönetici rolü.',
  ],
  steps: [
    {
      title: 'Meta’da uygulamanızı oluşturun',
      body: [
        'Buradaki uygulama, Meta’nın panelinde bağlantıya izin veren bir kayıttır; telefon uygulaması değildir. Kod yazmanız gerekmez.',
        '[My Apps](https://developers.facebook.com/apps) sayfasını açın, Facebook ile giriş yapın ve **Create App** düğmesine basın.',
        'Uygulamanın adını ve e-posta adresinizi yazın.',
        'Kullanım amaçları arasından **Connect with customers through WhatsApp** seçeneğini işaretleyin.',
        'İşletmenizin **Business portfolio** kaydını seçin ve son ekranda **Create app** düğmesine basın. Uygulamanın paneli açılır.',
      ],
    },
    {
      title: 'Numaranızı ekleyin ve iki kimliği kopyalayın',
      body: [
        'Uygulamanızda **Use cases**, ardından **Customize** bölümüne gidin ve yan menüden **API Setup** sayfasını açın.',
        '**Add phone number** düğmesine basın, işletmenizin görünen adını ve numarasını girin, numarayı SMS ya da aramayla gelen kodla doğrulayın.',
        '**From** alanında Meta’nın deneme numarasını değil, bu numarayı seçin.',
        '**Phone number ID** ve **WhatsApp Business Account ID** (yeni ekranlarda **Messaging account ID**) değerlerini kopyalayın ve işiniz bitene kadar saklayın. İkisi de telefon numarasının kendisi değildir.',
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
      title: 'Mesajlar için ödeme yöntemi ekleyin',
      body: [
        '[WhatsApp Manager](https://business.facebook.com/wa/manage/home/) sayfasını açın. Birden çok hesap görürseniz numaranızın bulunduğu hesabı seçin.',
        '**Overview** bölümüne gidin, **Add payment method** düğmesine basın ve kartınızı ekleyin.',
      ],
    },
    {
      title: 'Kalıcı bir erişim belirteci oluşturun',
      body: [
        '[Meta işletme ayarlarını](https://business.facebook.com/settings) açın, **Users**, ardından **System users** bölümüne gidin ve **Add** düğmesine basın. İstediğiniz bir ad yazın, rol olarak **Admin** seçin ve sistem kullanıcısını oluşturun.',
        '**Assign assets** düğmesine basın. Bu kullanıcıya uygulamanızı **Manage app** izniyle, WhatsApp hesabınızı da tam yetkiyle (**Full control**) verin. Listede **Messaging accounts** da varsa oradaki hesabınızı da tam yetkiyle verin.',
        '**Generate token** düğmesine basın ve uygulamanızı seçin. Süre için **Never** seçeneği varsa onu seçin. Yalnızca 60 gün varsa süre dolmadan yeni bir belirteç oluşturup **Bağlantı** bölümünde girin; aksi hâlde bağlantı durur.',
        'Şu iki izni işaretleyin: `whatsapp_business_messaging` ve `whatsapp_business_management`',
        'Belirteci hemen kopyalayın ve işiniz bitene kadar saklayın; bir daha gösterilmez.',
        'Onun yerine **API Setup** sayfasındaki geçici belirteci kullanmayın; kısa sürede geçersiz olur.',
      ],
    },
    {
      title: 'Değerleri buraya girin',
      body: [
        'Eklentiyi henüz kurmadıysanız önce bu sayfanın üstündeki **Kur** düğmesine basın. Sonra iki kimliği, erişim belirtecini ve **App secret** değerini bu sayfaya girin.',
        'Numara yeniyse altı haneli bir PIN de belirleyin ve bir yere not edin. Numarada zaten iki adımlı doğrulama varsa mevcut PIN’i yazın.',
        '**Bağla** düğmesine basın. Birkaç saniye sonra bu sayfada bağlantının kurulduğunu ve kalan adımları görürsünüz.',
      ],
      slot: 'connect',
    },
    {
      title: 'Gelen mesajların adresini Meta’ya verin',
      body: [
        'Meta’daki uygulamanızda **Use cases**, **Customize**, ardından **Configuration** sayfasına gidin.',
        'Geri çağırma adresini ve doğrulama belirtecini bu sayfadan kopyalayıp **Callback URL** ve **Verify token** alanlarına yapıştırın.',
        '**Verify and save** düğmesine basın. Ardından Meta’daki aynı sayfada, **Webhook fields** listesinde `messages` için **Subscribe** seçeneğini açın; açık değilse hiçbir mesaj gelmez.',
      ],
      slot: 'webhook',
    },
    {
      title: 'Başka bir telefondan deneyin',
      body: [
        'Başka bir numaradan işletme numaranıza WhatsApp mesajı gönderin.',
        'Mesaj **Gelen Kutusu**’nda görünmeli. Oradan yanıtlayın ve yanıtın WhatsApp’a ulaştığını kontrol edin.',
        '**Bağlantı** bölümünde, **Müşterileriniz için bağlantı** altındaki hazır sohbet adresini kopyalayıp müşterilerinizle paylaşın.',
      ],
    },
  ],
  check: [
    'Bu sayfanın üstünde **Etkin** durumunu, **Bağlantı** bölümünde de numaranızı görürsünüz.',
    '**Bağlantı** bölümünde Meta’nın geri çağırma adresini doğruladığı yazar.',
    'Deneme mesajı Gelen Kutusu’na geldi ve yanıtınız WhatsApp’a ulaştı.',
  ],
  turnOff: [
    'WhatsApp mesajları Gelen Kutusu’na gelmez ve buradan yanıt gitmez; ne ekipten ne de yapay zekâ asistanından.',
    'Bu sürede gelen mesajlar saklanmaz ve yeniden açtığınızda da gelmez.',
    'Numara bağlı kalır; ayarlarınız ve önceki sohbetler de durur. Yeniden açtığınızda eskisi gibi çalışır; tekrar bağlamanız gerekmez.',
  ],
  remove: [
    'Numaranın bu çalışma alanıyla bağlantısı kesilir; erişim belirteci ve App secret sunucularımızdan silinir.',
    'Önceki sohbetler, mesajlar ve ayarlarınız kalır.',
    'Meta’daki uygulamanız, numaranız ve WhatsApp hesabınız olduğu gibi kalır. Artık gerekmiyorsa belirteci **System users** bölümünde iptal edin, uygulamayı da Meta’da silin.',
  ],
  limits: [
    'Meta’ya göre WhatsApp Business Platform; Küba, İran, Kuzey Kore, Suriye, Kırım, Donetsk ve Luhansk’taki işletmelere sunulmaz ve bu yolla gönderilen mesajlar oradaki WhatsApp kullanıcılarına ulaşmaz.',
    'Müşterinin son mesajından sonra 24 saat içinde yanıt verebilirsiniz. Bu süre geçince yeniden yazmasını beklersiniz; bu WhatsApp’ın kuralıdır.',
    'Önce müşterinin yazması gerekir. Buradan sohbet başlatamaz, toplu mesaj veya reklam gönderemezsiniz.',
    'Meta, her numara için ayda 1.000 yanıtı ücretsiz iletir, sonrakilerin ücretini ödeme yönteminizden alır. Ödeme yöntemi eklemediyseniz bu sayıdan sonra gönderim durur.',
    'Bir çalışma alanına bir numara bağlanır ve o numara aynı anda WhatsApp veya WhatsApp Business uygulamasında çalışmaz.',
    'Müşteriden 25 MB’a kadar fotoğraf, ses, MP4 video, PDF ve metin dosyası gelir. Word, Excel ve zip dosyaları gelmez; sohbette yalnızca müşterinin bir dosya gönderdiği yazar.',
    'Çıkartma sabit bir görsel; konum, haritayı açan bir bağlantı; kişi kartı ve kataloğunuzdan verilen sipariş ise metin olarak gelir. Anket gibi WhatsApp’ın bize iletmediği içerikler görünmez; sohbette yalnızca müşterinin burada gösterilemeyen bir mesaj gönderdiği yazar.',
    'WhatsApp, müşterilerin numarasını gizleyip kullanıcı adıyla yazmasına izin verir. Bu durumda müşterinin adını ve kullanıcı adını görür, her zamanki gibi yanıt verirsiniz.',
    'Gelen Kutusu’ndan 25 MB’a kadar PDF ve metin dosyası, 5 MB’a kadar JPG veya PNG görsel gönderebilirsiniz. WhatsApp daha büyük görselleri kabul etmez.',
  ],
  privacy: [
    'Yazan herkesin WhatsApp numarası (gizlemediyse), profil adı ve kullanıcı adı, mesajları ve dosyalarıyla birlikte bu çalışma alanında saklanır.',
    'Mesajlar Meta’nın sunucularından geçer; bu yüzden Meta’nın gizlilik kuralları da geçerlidir.',
    'Erişim belirteci ve App secret şifrelenir ve bir daha kimseye gösterilmez. PIN yalnızca numarayı kaydetmek için Meta’ya iletilir, bizde tutulmaz.',
  ],
  problems: [
    {
      title: 'Belirteç kabul edilmiyor ya da bir süre sonra çalışmıyor',
      body: '**API Setup** sayfasındaki geçici belirteci girmişsinizdir, belirtecin süresi dolmuştur ya da iki izinden biri eksiktir. **System users** bölümünde iki izni de içeren yeni bir belirteç oluşturun ve **Bağlantı** bölümünde **Yeni bilgileri gir** düğmesiyle girin. Orada bütün değerleri yeniden yazarsınız.',
    },
    {
      title: 'Numaranın henüz kayıtlı olmadığı yazıyor',
      body: 'Numara Meta’ya eklenmiş ama bu yolla mesajlaşmak için kaydedilmemiştir. Altı haneli bir PIN yazıp yeniden bağlayın, kaydı biz yapalım.',
    },
    {
      title: 'PIN kabul edilmiyor',
      body: 'Numaranın iki adımlı doğrulama için zaten bir PIN’i vardır. Onu yazın ya da [WhatsApp Manager](https://business.facebook.com/wa/manage/home/) içinde, numaranın ayarlarındaki **Two-step verification** bölümünde değiştirin. Üst üste denemeyin: Meta birkaç denemeden sonra kaydı 72 saate kadar kapatır.',
    },
    {
      title: 'Meta **Verify and save** adımında hata veriyor',
      body: 'Adres veya doğrulama belirteci eksik kopyalanmıştır. İkisini de **Bağlantı** bölümündeki kopyalama düğmeleriyle yeniden kopyalayın, Meta’daki alanları boşaltıp tekrar yapıştırın.',
    },
    {
      title: 'Müşterilerin mesajları Gelen Kutusu’na gelmiyor',
      body: 'Dört şeyi kontrol edin: eklenti açık mı, **Configuration** sayfasında `messages` alanı açık mı, uygulama yayınlandı mı ve **App secret** doğru mu. Ardından **Bağlantı** bölümünde **Bağlantıyı kontrol et** düğmesine, sorun gösterirse **Onar** düğmesine basın.',
    },
    {
      title: 'Yanıtınız müşteriye ulaşmıyor',
      body: 'Nedeni Gelen Kutusu’nda o mesajın altında yazar. Müşterinin son mesajının üzerinden 24 saatten fazla geçtiyse yeniden yazmasını bekleyin. Geçmediyse [WhatsApp Manager](https://business.facebook.com/wa/manage/home/) içinde ödeme yönteminizin çalıştığını, ödenmemiş borcunuz olmadığını ve hesabın kısıtlanmadığını kontrol edin. Ödeme sorununu giderdikten sonra gönderimin yeniden başlaması 24 saati bulabilir.',
    },
    {
      title: 'Numarayı eklerken Meta kabul etmiyor',
      body: 'Genellikle numara hâlâ WhatsApp veya WhatsApp Business uygulamasında etkindir. Uygulamanın içinden o numaranın hesabını silin ve biraz sonra yeniden deneyin.',
    },
  ],
  faq: [
    {
      title: 'Her ülkede çalışır mı?',
      body: 'Hayır. Meta’ya göre Küba, İran, Kuzey Kore, Suriye, Kırım, Donetsk ve Luhansk’taki işletmeler WhatsApp Business Platform’u kullanamaz ve mesajlar oradaki WhatsApp kullanıcılarına ulaşmaz. O müşteriler için başka bir mesajlaşma uygulaması kullanın.',
    },
    {
      title: 'Mesajların ücreti ne kadar ve kime öderim?',
      body: 'Bize değil, Meta’ya ödersiniz. Her numara için ayda 1.000 yanıt ücretsizdir. Sonraki her yanıt, Meta’nın tarifesine göre Meta’ya eklediğiniz ödeme yönteminden alınır.',
    },
    {
      title: 'Aynı numarayı telefonumda da kullanabilir miyim?',
      body: 'Hayır. Bir numara ya WhatsApp uygulamasında ya da bu yolla çalışır. Müşteri hizmetleri için ayrı bir numara kullanmanız daha iyidir.',
    },
    {
      title: 'Önceki WhatsApp sohbetlerim buraya gelir mi?',
      body: 'Hayır. Burada yalnızca bağladıktan sonra gelen mesajları görürsünüz.',
    },
    {
      title: 'Bir gün sonra müşteriye neden yanıt veremiyorum?',
      body: 'WhatsApp, müşterinin son mesajından sonra yalnızca 24 saat yanıt vermenize izin verir. Müşteri yeniden yazınca 24 saatiniz daha olur.',
    },
    {
      title: 'İşletmemi Meta’da doğrulatmam gerekir mi?',
      body: 'Başlamak ve müşterilere yanıt vermek için hayır. Uygulama yalnızca kendi işletmeniz için olduğundan **App Review** (uygulama incelemesi) de gerekmez. Meta ileride hesabınız için **Business verification** isterse bunu Meta’nın işletme ayarlarında yaparsınız.',
    },
    {
      title: 'Müşteriler menüyü nasıl açar?',
      body: '`/menu` yazarak. Önce yapay zekâ asistanı yanıtlıyorsa `/new` yazınca açılır. Menü kendiliğinden açılmaz; bunu WhatsApp profilinizde veya bir yanıtta belirtin.',
    },
    {
      title: 'Kapatmak, bağlantıyı kesmek ve kaldırmak arasındaki fark nedir?',
      body: 'Kapatmak geçicidir: bağlantı kalır ama hiçbir şey alınmaz ve gönderilmez. Bağlantıyı kesmek belirteci siler; böylece başka bir numara bağlayabilirsiniz. Kaldırmak aynısını yapar ve eklentiyi de bu çalışma alanından çıkarır. Üçünde de sohbetleriniz ve ayarlarınız kalır.',
    },
  ],
};

export default guide;
