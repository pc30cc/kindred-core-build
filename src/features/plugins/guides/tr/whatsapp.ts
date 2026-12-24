import type { PluginGuide } from '../types';

const guide: PluginGuide = {
  benefits: [
    {
      title: 'WhatsApp numaranız tüm ekip için',
      body: 'İşletme numaranıza gelen mesajlar Gelen Kutusu’na düşer. Birkaç kişi aynı anda yanıtlayabilir, ortak bir telefon gerekmez.',
    },
    {
      title: 'Meta’nın resmî yoluyla',
      body: 'Bağlantı, Meta’nın kendi platformu olan WhatsApp Cloud API üzerinden kurulur. Numara, uygulama ve WhatsApp hesabı sizin adınıza kalır.',
    },
    {
      title: 'Soru ve yardım yazıları menüsü',
      body: 'Müşteriler birkaç düğmeyle Bilgi Bankanızdaki soruları ve yazıları WhatsApp’ın içinde okur.',
    },
    {
      title: 'Yapay zekâ asistanının desteği',
      body: 'Planınızda yapay zekâ asistanı varsa önce onun yanıtlamasını, gerektiğinde sohbeti ekibe devretmesini seçebilirsiniz.',
    },
  ],
  requirements: [
    'Meta’nın hizmet verdiği ülkelerde bir işletme ve müşteriler. Meta’ya göre Küba, İran, Kuzey Kore, Suriye, Kırım, Donetsk ve Luhansk’taki işletmeler WhatsApp Business Platform’u kullanamaz ve bu yolla gönderilen mesajlar oradaki kişilere ulaşmaz.',
    '[Meta for Developers](https://developers.facebook.com/) sitesine kayıtlı bir Facebook hesabı ve Meta’da bir **Business portfolio** (işletme portföyü).',
    'SMS veya arama alabilen ve WhatsApp ya da WhatsApp Business uygulamasında etkin olmayan bir numara. Etkinse önce uygulamanın içinden o numaranın hesabını silin; sohbetleri telefondan gider.',
    'Meta için bir ödeme yöntemi. Mesajların ücretini biz değil, Meta alır.',
    'Web sitenizdeki gizlilik politikası ve kullanım koşulları sayfalarının adresleri. Meta, uygulamayı yayınlamak için bunları ister.',
    'Bu çalışma alanında sahip veya yönetici rolü.',
  ],
  steps: [
    {
      title: 'Meta’da uygulamanızı oluşturun',
      body: [
        '[My Apps](https://developers.facebook.com/apps) sayfasını açın, Facebook ile giriş yapın ve **Create App** düğmesine basın.',
        'Uygulamanın adını ve e-posta adresinizi yazın.',
        'Kullanım amacı olarak **Connect with customers through WhatsApp** seçeneğini seçin.',
        'İşletmenizin **Business portfolio** kaydını seçin ve uygulamayı oluşturmayı tamamlayın.',
      ],
    },
    {
      title: 'Numaranızı ekleyin ve iki kimliği kopyalayın',
      body: [
        'Uygulamanızda **Use cases**, ardından **Customize** bölümüne gidin ve yan menüden **API Setup** sayfasını açın.',
        'İşletme numaranızı ekleyin ve SMS ya da aramayla gelen kodla doğrulayın.',
        '**Phone number ID** ve **WhatsApp Business Account ID** değerlerini kopyalayın. İkisi de telefon numarasının kendisi değildir.',
      ],
    },
    {
      title: '**App secret** değerini kopyalayın',
      body: [
        'Uygulamanın menüsünde **App settings**, ardından **Basic** sayfasına gidin.',
        '**App secret** yanındaki **Show** düğmesine basın ve değeri kopyalayın.',
        'Gelen her mesajın gerçekten Meta’dan geldiğini bu değerle doğrularız.',
      ],
    },
    {
      title: 'Kalıcı bir erişim belirteci oluşturun',
      body: [
        '[Meta işletme ayarlarını](https://business.facebook.com/settings) açın, **Users**, ardından **System users** bölümüne gidin ve **Add** ile bir sistem kullanıcısı oluşturun.',
        '**Assign assets** düğmesine basın; bu kullanıcıya uygulamanızı **Manage app** izniyle, WhatsApp hesabınızı da tam yetkiyle verin.',
        '**Generate token** düğmesine basın ve uygulamanızı seçin. Süre için **Never** seçeneği varsa onu seçin.',
        'Şu iki izni işaretleyin: `whatsapp_business_messaging` ve `whatsapp_business_management`',
        'Belirteci hemen kopyalayın; bir daha gösterilmez.',
        'Onun yerine **API Setup** sayfasındaki geçici belirteci kullanmayın; kısa sürede geçersiz olur.',
      ],
    },
    {
      title: 'Değerleri buraya girin',
      body: [
        'İki kimliği, erişim belirtecini ve **App secret** değerini bu sayfaya girin.',
        'Numara yeniyse altı haneli bir PIN de belirleyin ve bir yere not edin. Numarada zaten iki adımlı doğrulama varsa mevcut PIN’i yazın.',
        '**Bağla** düğmesine basın.',
      ],
      slot: 'connect',
    },
    {
      title: 'Gelen mesajların adresini Meta’ya verin',
      body: [
        'Meta’daki uygulamanızda **Use cases**, **Customize**, ardından **Configuration** sayfasına gidin.',
        'Geri çağırma adresini ve doğrulama belirtecini bu sayfadan kopyalayıp **Callback URL** ve **Verify token** alanlarına yapıştırın.',
        '**Verify and save** düğmesine basın.',
        'Aynı sayfadaki listede `messages` alanı için **Subscribe** seçeneğini açın.',
      ],
      slot: 'webhook',
    },
    {
      title: 'Ödeme yöntemi ekleyin ve uygulamayı yayınlayın',
      body: [
        '**WhatsApp Manager** içinde **Overview** sayfasını açın, **Add payment method** düğmesine basın ve kartınızı ekleyin.',
        'Meta’daki uygulamanızda **App settings**, ardından **Basic** sayfasına gidin; gizlilik politikası ve kullanım koşulları adreslerini, simgeyi ve kategoriyi doldurun.',
        '**Publish** bölümüne gidin, listede kalanları tamamlayın ve uygulamayı yayınlayın. O zamana kadar normal müşterilerin mesajları gelmez.',
      ],
    },
    {
      title: 'Başka bir telefondan deneyin',
      body: [
        'Başka bir numaradan işletme numaranıza WhatsApp mesajı gönderin.',
        'Mesaj **Gelen Kutusu** içinde görünmeli. Oradan yanıtlayın ve yanıtın WhatsApp’a ulaştığını kontrol edin.',
        'Sohbet bağlantısını müşterilerinize verin: `https://wa.me/` ve ardından ülke koduyla, baştaki sıfır olmadan numaranız; örneğin `https://wa.me/15551234567`',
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
    'Numara bağlı kalır; ayarlarınız ve önceki sohbetler de durur. Açtığınızda, yeniden bağlamadan çalışır.',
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
    'Meta, her numara için ayda 1.000 yanıtı ücretsiz iletir, kalanı ödeme yönteminizden alır. Ödeme yöntemi eklemediyseniz bu sayıdan sonra gönderim durur.',
    'Buraya bağlı bir numara aynı anda WhatsApp veya WhatsApp Business uygulamasında çalışmaz.',
    'Müşteriden 25 MB’a kadar fotoğraf, ses, MP4 video, PDF ve metin dosyası gelir. Word, Excel ve zip dosyaları gelmez; sohbette yalnızca müşterinin bir dosya gönderdiği yazar.',
    'Çıkartma sabit bir görsel, konum haritayı açan bir bağlantı, kişi kartı ve kataloğunuzdan verilen sipariş ise metin olarak gelir. Anket gibi WhatsApp’ın bize iletmediği mesajlar sohbette yalnızca bildirilir.',
    'WhatsApp, müşterilerin numaralarını bir kullanıcı adının arkasına gizlemesine izin verir. O zaman adını ve kullanıcı adını görür, her zamanki gibi yanıt verirsiniz.',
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
      body: '**API Setup** sayfasındaki geçici belirteci girmişsinizdir, belirtecin süresi dolmuştur ya da iki izinden biri eksiktir. **System users** bölümünde iki izni de içeren yeni bir belirteç oluşturun ve **Bağlantı** bölümünde değiştirin.',
    },
    {
      title: 'Numaranın henüz kayıtlı olmadığı yazıyor',
      body: 'Numara Meta’da eklenmiş ama bu yolla mesajlaşmak için kaydedilmemiştir. Altı haneli bir PIN yazıp yeniden bağlayın, kaydı biz yapalım.',
    },
    {
      title: 'PIN kabul edilmiyor',
      body: 'Numaranın iki adımlı doğrulama için zaten bir PIN’i vardır. Onu yazın ya da **WhatsApp Manager** içinde değiştirin. Üst üste denemeyin: Meta birkaç denemeden sonra kaydı 72 saate kadar kapatır.',
    },
    {
      title: 'Meta **Verify and save** adımında hata veriyor',
      body: 'Adres veya doğrulama belirteci eksik kopyalanmıştır. İkisini de bu sayfadaki kopyalama düğmeleriyle yeniden kopyalayın, Meta’daki alanları boşaltıp tekrar yapıştırın.',
    },
    {
      title: 'Müşterilerin mesajları Gelen Kutusu’na gelmiyor',
      body: 'Dört şeye bakın: eklenti açık mı, **Configuration** sayfasında `messages` alanı açık mı, uygulama yayınlandı mı ve **App secret** doğru mu. Ardından **Bağlantı** bölümünde bağlantıyı kontrol edin, sorun varsa onarın.',
    },
    {
      title: 'Yanıtınız müşteriye ulaşmıyor',
      body: 'Son mesajının üzerinden 24 saatten fazla geçtiyse yeniden yazmasını bekleyin. Geçmediyse **WhatsApp Manager** içinde ödeme yönteminin ekli olduğuna ve hesabın kısıtlanmadığına bakın.',
    },
    {
      title: 'Meta numarayı eklerken reddediyor',
      body: 'Numara hâlâ WhatsApp veya WhatsApp Business uygulamasında etkindir. Uygulamanın içinden o numaranın hesabını silin ve biraz sonra yeniden deneyin.',
    },
  ],
  faq: [
    {
      title: 'Her ülkede çalışır mı?',
      body: 'Hayır. Meta’ya göre Küba, İran, Kuzey Kore, Suriye, Kırım, Donetsk ve Luhansk’taki işletmeler WhatsApp Business Platform’u kullanamaz ve mesajlar oradaki WhatsApp kullanıcılarına ulaşmaz. O müşteriler için başka bir mesajlaşma uygulaması kullanın.',
    },
    {
      title: 'Mesajların ücreti ne kadar ve kime öderim?',
      body: 'Bize değil, Meta’ya ödersiniz. Her numara için ayda 1.000 yanıt ücretsizdir. Sonraki her yanıt, Meta’nın tarifesine göre Meta’da eklediğiniz ödeme yönteminden alınır.',
    },
    {
      title: 'Aynı numarayı telefonumda da kullanabilir miyim?',
      body: 'Hayır. Bir numara ya WhatsApp uygulamasında ya da bu yolla çalışır. Müşteri hizmetleri için ayrı bir numara kullanmanız daha iyidir.',
    },
    {
      title: 'Önceki WhatsApp sohbetlerim buraya gelir mi?',
      body: 'Hayır. Yalnızca bağladıktan sonra gelen mesajlar gelir.',
    },
    {
      title: 'Bir gün sonra müşteriye neden yanıt veremiyorum?',
      body: 'WhatsApp, müşterinin son mesajından sonra yalnızca 24 saat serbest yanıta izin verir. Müşteri yeniden yazınca bu süre baştan başlar.',
    },
    {
      title: 'İşletmemi Meta’da doğrulatmam gerekir mi?',
      body: 'Başlamak ve müşterilere yanıt vermek için hayır. Meta ileride hesabınız için **Business verification** isterse bunu Meta’nın işletme ayarlarında yaparsınız.',
    },
    {
      title: 'Müşteriler menüyü nasıl açar?',
      body: '`/menu` yazarak. Önce yapay zekâ asistanı yanıtlıyorsa `/new` yazınca açılır. Menü kendiliğinden açılmaz; bunu WhatsApp profilinizde veya bir yanıtta belirtin.',
    },
    {
      title: 'Kapatmak, bağlantıyı kesmek ve kaldırmak arasındaki fark nedir?',
      body: 'Kapatmak geçicidir: bağlantı kalır, yalnızca hiçbir şey alınmaz ve gönderilmez. Bağlantıyı kesmek belirteci siler; böylece başka bir numara bağlayabilirsiniz. Kaldırmak aynısını yapar ve eklentiyi de bu çalışma alanından çıkarır. Üçünde de sohbetleriniz ve ayarlarınız kalır.',
    },
  ],
};

export default guide;
