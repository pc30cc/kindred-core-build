import type { PluginGuide } from '../types';

const guide: PluginGuide = {
  benefits: [
    {
      title: 'X direkt mesajları diğer sohbetlerin yanında',
      body: 'İşletmenizin X hesabına gönderilen mesajlar Gelen Kutusu’na düşer, ekip oradan yanıtlar.',
    },
    {
      title: 'Hesap şifresini vermeden',
      body: 'Girişi X’in kendi sayfasında yaparsınız, şifrenizi hiç görmeyiz. Erişimi istediğiniz an X’in ayarlarından geri alabilirsiniz.',
    },
    {
      title: 'Masraf sizin denetiminizde',
      body: 'X kredisini kendiniz satın alırsınız. Kullanımı X’in konsolunda görür, bir harcama sınırı koyabilirsiniz.',
    },
    {
      title: 'Yapay zekâ asistanının desteği',
      body: 'Planınızda yapay zekâ asistanı varsa önce onun yanıtlamasını, gerektiğinde sohbeti ekibe devretmesini seçebilirsiniz.',
    },
  ],
  requirements: [
    'İşletmenizin, giriş yapabildiğiniz X hesabı.',
    'X’ten kredi almak için bir banka kartı. Bu yolla mesaj okumak ve göndermek ücretlidir ve X bu hizmeti her ülkede satmaz; başlamadan önce kredi alıp alamadığınıza bakın.',
    'Bu çalışma alanında sahip veya yönetici rolü.',
  ],
  steps: [
    {
      title: 'X’te uygulamanızı oluşturun',
      body: [
        'Buradaki uygulama, X konsolunda bağlantıya izin veren bir kayıttır; telefon uygulaması değildir. Kod yazmanız gerekmez.',
        '[X geliştirici konsolunu](https://console.x.com) açın, işletmenizin hesabıyla giriş yapın ve geliştirici sözleşmesini kabul edin.',
        '**New App** (veya **Create App**) düğmesine basın; uygulamanın adını, kısa bir açıklamayı ve ne için kullanılacağını yazın, örneğin müşteri mesajlarını yanıtlamak.',
        'Önce **Pay-per-use** paketini, ardından **Production** ortamını seçin. Aksi hâlde X genellikle bağlantıyı reddeder.',
        'Bunlar sorulmazsa ya da uygulamanız zaten varsa uygulamayı açın ve **Move to package** düğmesine basın.',
        'X bu sırada size anahtarlar gösterirse onlara ihtiyacınız yok; doğru olanları 4. adımda alırsınız.',
      ],
    },
    {
      title: 'Kredi satın alın',
      body: [
        'X konsolunda **Billing**, ardından **Credits** sayfasına gidin ve kredi alın. Kredi olmadan hiçbir mesaj okunmaz ve gönderilmez.',
        'X, okunan her mesaj için (kendi yanıtlarınız dahil) kredinizden yaklaşık 0,01 dolar, gönderilen her mesaj için yaklaşık 0,015 dolar düşer.',
        'Aynı yerde her dönem için bir harcama sınırı (**Spending limit**) koyabilirsiniz.',
      ],
    },
    {
      title: 'Uygulama için X ile girişi ayarlayın',
      body: [
        'X konsolunda uygulamanızı açın. **Keys & Tokens** altında, **User authentication settings** yanındaki **Set up** düğmesine basın. Bu ayarı daha önce yaptıysanız uygulama sayfasının üstündeki **Settings** düğmesine basın.',
        '**App permissions** altında **Read and write and Direct message** seçeneğini seçin. **App permissions** görünmüyorsa devam edin.',
        '**Type of App** altında **Web App, Automated App or Bot** seçeneğini seçin.',
        'Geri dönüş adresini bu sayfadan kopyalayın ve hiçbir şeyini değiştirmeden **Callback URI / Redirect URL** alanına yapıştırın. Eklentiyi henüz kurmadıysanız adresi görmek için önce bu sayfanın üstündeki **Kur** düğmesine basın.',
        'Web sitenizin adresini **Website URL** alanına yazın ve **Save Changes** düğmesine basın.',
      ],
      slot: 'address',
    },
    {
      title: '**Client ID** ve **Client Secret** değerlerini kopyalayın',
      body: [
        'Kaydettikten sonra X bu iki değeri gösterir. İkisini de hemen kopyalayın ve işiniz bitene kadar saklayın.',
        '**Client Secret** yalnızca bir kez gösterilir. Kaybederseniz **Keys & Tokens** bölümünde yenisini oluşturun.',
      ],
    },
    {
      title: 'Direkt mesajları herkese açın',
      body: [
        'X uygulamasında, işletmenizin hesabıyla **Settings and privacy** (Ayarlar ve gizlilik), **Privacy and safety** (Gizlilik ve güvenlik), ardından **Direct Messages** (Direkt Mesajlar) bölümüne gidin. Yeni sürümlerde bu bölümün adı **Chat** (Sohbet).',
        'Herkesin size yazabilmesini sağlayın: **Allow message requests from everyone** (herkesten mesaj isteğine izin ver) seçeneğini açın ya da **Allow message requests from** altında **Everyone** (Herkes) seçeneğini seçin. Aksi hâlde takip etmediğiniz kişiler size yazamaz.',
        'X bu hesapta X Chat için bir şifre (passcode) oluşturmanızı isterse oluşturmayın; X Chat’in şifreli mesajları Gelen Kutusu’na ulaşmaz.',
      ],
    },
    {
      title: 'Değerleri buraya girin ve X ile giriş yapın',
      body: [
        '**Client ID** ve **Client Secret** değerlerini bu sayfaya girin ve **X ile devam et** düğmesine basın.',
        'X’in sayfasında işletmenizin hesabıyla giriş yapın ve erişimi onaylayın.',
        'Tarayıcı sizi otomatik olarak bu sayfaya geri getirir. İşlemi aynı tarayıcıda ve 15 dakika içinde tamamlayın.',
      ],
      slot: 'connect',
    },
    {
      title: 'Başka bir hesaptan deneyin',
      body: [
        'Başka bir X hesabından işletmenize direkt mesaj gönderin.',
        'Mesaj bir iki dakika içinde **Gelen Kutusu**’nda görünür. Oradan yanıtlayın ve yanıtın X’e ulaştığını kontrol edin.',
      ],
    },
  ],
  check: [
    'Bu sayfanın üstünde **Etkin** durumunu, **Bağlantı** bölümünde de X hesabınızı görürsünüz.',
    'Deneme mesajı bir iki dakika içinde Gelen Kutusu’na geldi.',
    'Gelen Kutusu’ndan yazdığınız yanıt X’te aynı sohbete ulaştı.',
  ],
  turnOff: [
    'Yeni mesajlar okunmaz ve buradan yanıt gitmez; ne ekipten ne de yapay zekâ asistanından. X krediniz de kullanılmaz.',
    'Bu sürede gelen mesajlar yalnızca X’te kalır, yeniden açtığınızda da buraya gelmez.',
    'Hesap bağlı kalır; ayarlarınız ve önceki sohbetler de durur. Yeniden açtığınızda eskisi gibi çalışır; tekrar giriş yapmanız gerekmez.',
  ],
  remove: [
    'X hesabının bu çalışma alanıyla bağlantısı kesilir ve erişim anahtarları sunucularımızdan silinir.',
    'Önceki sohbetler, mesajlar ve ayarlarınız kalır. X’te de hiçbir şey silinmez.',
    'X’teki uygulamanız ve krediniz kalır. Erişimi tamamen geri almak için uygulamayı [X’in bağlı uygulamalar sayfasından](https://x.com/settings/connected_apps) kaldırın.',
  ],
  limits: [
    'Şifreli X Chat mesajları bu yolla gelmez. 1 Ocak 2027’den itibaren iki taraf da X Chat’i kurmuşsa bire bir sohbet şifrelenir ve mesajları Gelen Kutusu’na ulaşmaz. X Chat’i hiç kurmamış bir hesap, normal direkt mesajları kullanmaya devam eder.',
    'X, uygulamanın sahibinden okunan her mesaj için (kendi yanıtlarınız dahil) yaklaşık 0,01 dolar, gönderilen her mesaj için yaklaşık 0,015 dolar alır. Yeni bir mesaj gelip gelmediğini görmek için son mesajları yeniden okuruz ve X bunları her gün bir kez daha ücretlendirir: mesajsız bir günde yaklaşık 0,01 dolar, mesaj gelen bir günde en fazla yaklaşık 0,10 dolar. Bunu bize değil, X’e ödersiniz.',
    'Her hesap 15 dakikada en fazla 15, günde en fazla 1.440 mesaj gönderebilir. Bu, X’in koyduğu sınırdır.',
    'Yeni mesajlara yaklaşık dakikada bir bakarız; bu yüzden mesajlar diğer mesajlaşma uygulamalarına göre biraz geç gelir.',
    'X direkt mesajlarında düğme yoktur; bu yüzden diğer mesajlaşma uygulamalarındaki soru ve yardım makaleleri menüsü burada bulunmaz.',
    'Gelen Kutusu’ndan 5 MB’a kadar görseller görsel olarak gider. Diğer dosyalar mesajın içinde, 30 gün geçerli bir bağlantı olarak gönderilir.',
  ],
  privacy: [
    'Yazan herkesin X’teki adı, kullanıcı adı ve profil fotoğrafı, mesajları ve dosyalarıyla birlikte bu çalışma alanında saklanır.',
    'Yalnızca direkt mesajlar okunur. Hesabınızda paylaşım yapmayız, kimseyi takip etmeyiz ve engellemeyiz.',
    '**Client Secret** ve erişim anahtarları şifrelenir ve bir daha kimseye gösterilmez.',
  ],
  problems: [
    {
      title: '**X ile devam et** düğmesine basınca hata görüyorsunuz',
      body: 'X uygulamanızdaki geri dönüş adresi bu sayfadakiyle aynı değildir ya da **Client ID** ve **Client Secret** doğru kopyalanmamıştır. Adresi yeniden kopyalayın, değiştirmeden **User authentication settings** içine yapıştırın (3. adım) ve kaydedin. Ardından iki değeri de yeniden girin. Alanları görmüyorsanız **Başka bir uygulama kullan** düğmesine basın.',
    },
    {
      title: 'Bağlanmıyor ve X uygulamanızın gerekli erişimi olmadığı yazıyor',
      body: 'X konsolunda iki şeyi kontrol edin, sonra X ile yeniden giriş yapın. Birincisi, uygulama **Pay-per-use** paketinde ve **Production** ortamında olmalı. Değilse uygulamayı açın ve **Move to package** düğmesine basın. İkincisi, **User authentication settings** içinde **Read and write and Direct message** seçili olmalı. Bu seçenek hiç görünmüyorsa sorun değil.',
    },
    {
      title: 'Mesajlar kesildi ve kredinin bittiği yazıyor',
      body: 'X konsolunda **Billing**, ardından **Credits** sayfasına gidin ve kredi alın. Harcama sınırı koyduysanız dolmadığından emin olun. Ardından mesajlar en geç on dakika içinde kendiliğinden yeniden gelir; bu arada yazılanlar da ulaşır.',
    },
    {
      title: 'Biri yazmış, ama mesajı Gelen Kutusu’nda yok',
      body: 'İki dakika bekleyin. Yine gelmezse ya o sohbet X Chat ile şifrelenmiştir ve buradan geçmez ya da X bu kişinin size yazmasına izin vermemiştir. X’in ayarlarında herkesin size yazabildiğinden emin olun (5. adım).',
    },
    {
      title: 'Yanıtınız birine ulaşmıyor',
      body: 'Bu kişi direkt mesaj kabul etmiyordur ya da hesabınızı engellemiştir. Yanıtlar kimseye gitmiyorsa 15 dakikada 15 mesaj sınırı dolmuş olabilir; mesajlar biraz sonra gönderilir.',
    },
    {
      title: 'X ile yeniden giriş yapmanız isteniyor',
      body: 'Ya erişimi X’te geri aldınız ya da bu hesap hâlâ X’in 31 Mart 2027’de kapatacağı eski anahtarlarla bağlı. **Bağlantı** bölümünde X ile yeniden giriş yapın; sohbetleriniz ve ayarlarınız olduğu gibi kalır.',
    },
  ],
  faq: [
    {
      title: 'Şifreli X Chat mesajları da gelir mi?',
      body: 'Hayır. 1 Ocak 2027’den itibaren siz ve müşteri X Chat’i kurduysanız sohbetiniz şifrelenir ve mesajları bu yolla gelmez. İşletme hesabında X Chat için şifre oluşturmayın. Daha önce oluşturduysanız bu mesajları yalnızca X’in kendisinde görürsünüz.',
    },
    {
      title: 'Ne kadar tutar?',
      body: 'X’in kendisine ödersiniz: okunan her mesaj için (kendi yanıtlarınız dahil) yaklaşık 0,01 dolar, gönderilen her mesaj için 0,015 dolar ve yeni mesajlara bakmak için günde en fazla yaklaşık 0,10 dolar. Güncel fiyatları X konsolunda görürsünüz. Planınız bu eklentiyi artık içermiyorsa bağlantıyı kesin; böylece X bunun için sizden ücret almaz.',
    },
    {
      title: 'Uygulamayı neden kendim oluşturuyorum?',
      body: 'Çünkü X, mesajların ücretini uygulamanın sahibinden alır. Böylece yalnızca kendi hesabınızın masrafını ödersiniz ve erişimi istediğiniz an geri alabilirsiniz.',
    },
    {
      title: 'Önceki direkt mesajlarım buraya gelir mi?',
      body: 'Hayır. Burada yalnızca bağladıktan sonra gelen mesajları görürsünüz.',
    },
    {
      title: 'Yapay zekâ asistanı X’te de yanıt verir mi?',
      body: 'Planınızda varsa ve açıksa evet. **Mesajlar** bölümünde önce yapay zekâ asistanının mı yoksa yalnızca ekibin mi yanıtlayacağını seçersiniz. X, yanıtların otomatik olduğunun belli olmasını ister: bunu hesabın profil açıklamasına yazın ve hesabı **Settings** (Ayarlar), **Your account** (Hesabın), ardından **Automation** (Otomasyon) bölümünde otomatik olarak işaretleyin.',
    },
    {
      title: 'Kapatmak, bağlantıyı kesmek ve kaldırmak arasındaki fark nedir?',
      body: 'Kapatmak geçicidir: bağlantı kalır ama hiçbir şey alınmaz ve gönderilmez. Bağlantıyı kesmek erişim anahtarlarını siler; böylece başka bir hesap bağlayabilirsiniz. Kaldırmak aynısını yapar ve eklentiyi de bu çalışma alanından çıkarır. Üçünde de sohbetleriniz ve ayarlarınız kalır.',
    },
  ],
};

export default guide;
