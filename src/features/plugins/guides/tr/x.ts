import type { PluginGuide } from '../types';

const guide: PluginGuide = {
  benefits: [
    {
      title: 'X direkt mesajları diğer sohbetlerin yanında',
      body: 'İşletmenizin X hesabına gönderilen mesajlar Gelen Kutusu’na düşer, ekip oradan yanıtlar.',
    },
    {
      title: 'Hesap parolasını vermeden',
      body: 'Girişi X’in kendi sayfasında yaparsınız, parolanızı hiç görmeyiz. Erişimi istediğiniz an X’in ayarlarından geri alabilirsiniz.',
    },
    {
      title: 'Masraf sizin denetiminizde',
      body: 'Uygulama ve X kredisi sizin adınızadır. Kullanımı X’in konsolunda görür, bir harcama sınırı koyabilirsiniz.',
    },
    {
      title: 'Yapay zekâ asistanının desteği',
      body: 'Planınızda yapay zekâ asistanı varsa önce onun yanıtlamasını, gerektiğinde sohbeti ekibe devretmesini seçebilirsiniz.',
    },
  ],
  requirements: [
    'İşletmenizin, giriş yapabildiğiniz X hesabı.',
    'X’ten kredi almak için bir banka kartı. Bu yolla mesaj okumak ve göndermek ücretlidir ve X bu hizmeti her ülkede satmaz; başlamadan önce kredi alabildiğinize bakın.',
    'Bu çalışma alanında sahip veya yönetici rolü.',
  ],
  steps: [
    {
      title: 'X’te uygulamanızı oluşturun',
      body: [
        '[X geliştirici konsolunu](https://console.x.com) açın, işletmenizin hesabıyla giriş yapın ve geliştirici sözleşmesini kabul edin.',
        '**New App** düğmesine basın; uygulamanın adını, kısa bir açıklamayı ve ne için kullanılacağını yazın, örneğin müşteri mesajlarını yanıtlamak.',
      ],
    },
    {
      title: 'Kredi satın alın',
      body: [
        'X konsolunda **Billing**, ardından **Credits** sayfasına gidin ve kredi alın. Kredi olmadan hiçbir mesaj okunmaz ve gönderilmez.',
        'X, okunan her mesaj için yaklaşık 0,01 dolar, gönderilen her mesaj için yaklaşık 0,015 dolar düşer.',
        'Aynı yerde her dönem için bir harcama sınırı (**Spending limit**) koyabilirsiniz.',
      ],
    },
    {
      title: 'Uygulama için X ile girişi ayarlayın',
      body: [
        'Uygulamanızın sayfasında **User authentication settings** bölümünü açın.',
        '**App permissions** altında **Read and write and Direct message** seçeneğini seçin.',
        '**Type of App** altında **Web App, Automated App or Bot** seçeneğini seçin.',
        'Geri dönüş adresini bu sayfadan kopyalayın ve hiçbir şeyini değiştirmeden **Callback URI / Redirect URL** alanına yapıştırın.',
        'Web sitenizin adresini **Website URL** alanına yazın ve **Save** düğmesine basın.',
      ],
      slot: 'address',
    },
    {
      title: '**Client ID** ve **Client Secret** değerlerini kopyalayın',
      body: [
        'Kaydettikten sonra X bu iki değeri gösterir. İkisini de hemen kopyalayın.',
        '**Client Secret** yalnızca bir kez gösterilir. Kaybederseniz **Keys and tokens** bölümünde yenisini oluşturun.',
      ],
    },
    {
      title: 'Direkt mesajları herkese açın',
      body: [
        'X uygulamasında, işletmenizin hesabıyla **Settings and privacy** (Ayarlar ve gizlilik), **Privacy and safety** (Gizlilik ve güvenlik), ardından **Direct Messages** bölümüne gidin.',
        'Takip etmediğiniz kişiler de yazabilsin diye **Allow message requests from everyone** (herkesten mesaj isteğine izin ver) seçeneğini seçin.',
        'X bu hesap için bir sohbet parolası (X Chat) oluşturmayı önerirse oluşturmayın; şifreli mesajları Gelen Kutusu’na ulaşmaz.',
      ],
    },
    {
      title: 'Değerleri buraya girin ve X ile giriş yapın',
      body: [
        '**Client ID** ve **Client Secret** değerlerini bu sayfaya girin ve **X ile devam et** düğmesine basın.',
        'X’in sayfasında işletmenizin hesabıyla giriş yapın ve erişimi onaylayın.',
        'Bu sayfaya kendiliğinden dönersiniz. İşlemi aynı tarayıcıda ve 15 dakika içinde tamamlayın.',
      ],
      slot: 'connect',
    },
    {
      title: 'Başka bir hesaptan deneyin',
      body: [
        'Başka bir X hesabından işletmenize direkt mesaj gönderin.',
        'Mesaj bir iki dakika içinde **Gelen Kutusu** içinde görünür. Oradan yanıtlayın ve yanıtın X’e ulaştığını kontrol edin.',
      ],
    },
  ],
  check: [
    'Bu sayfanın üstünde **Etkin** durumunu, **Bağlantı** bölümünde de X hesabınızı görürsünüz.',
    'Deneme mesajı bir iki dakika içinde Gelen Kutusu’na geldi.',
    'Gelen Kutusu’ndan yazdığınız yanıt X’te aynı konuşmaya ulaştı.',
  ],
  turnOff: [
    'Yeni mesajlar okunmaz ve buradan yanıt gitmez; ne ekipten ne de yapay zekâ asistanından. X krediniz de kullanılmaz.',
    'Bu sürede gelen mesajlar yalnızca X’te kalır, yeniden açtığınızda da buraya gelmez.',
    'Hesap bağlı kalır; ayarlarınız ve önceki sohbetler de durur. Açtığınızda, yeniden giriş yapmadan çalışır.',
  ],
  remove: [
    'X hesabının bu çalışma alanıyla bağlantısı kesilir ve erişim anahtarları sunucularımızdan silinir.',
    'Önceki sohbetler, mesajlar ve ayarlarınız kalır. X’te de hiçbir şey silinmez.',
    'X’teki uygulamanız ve krediniz kalır. Erişimi tamamen kapatmak için uygulamayı [X’in bağlı uygulamalar sayfasından](https://x.com/settings/connected_apps) kaldırın.',
  ],
  limits: [
    'Şifreli X Chat mesajları bu bağlantıdan gelmez. 1 Ocak 2027’den itibaren iki taraf da X Chat’i kurmuşsa bire bir konuşma şifrelenir ve mesajları Gelen Kutusu’na ulaşmaz. X Chat’i hiç kurmamış bir hesap normal direkt mesajlarda kalır.',
    'X, uygulamanın sahibinden okunan her mesaj için yaklaşık 0,01 dolar, gönderilen her mesaj için yaklaşık 0,015 dolar alır. Bunu bize değil, X’e ödersiniz.',
    'Her hesap 15 dakikada yaklaşık 15, günde 1.440 mesaj gönderebilir. Bu, X’in koyduğu sınırdır.',
    'Yeni mesajlara yaklaşık dakikada bir bakarız; bu yüzden diğer mesajlaşma uygulamalarından biraz geç gelirler.',
    'X direkt mesajlarında düğme ve menü yoktur. Konuşma metin ve görselle ilerler.',
    'Gelen Kutusu’ndan 5 MB’a kadar görseller görsel olarak gider. Diğer dosyalar mesajın içinde bağlantı olarak gönderilir.',
  ],
  privacy: [
    'Yazan herkesin X’teki kullanıcı adı ve profil fotoğrafı, mesajları ve dosyalarıyla birlikte bu çalışma alanında saklanır.',
    'Yalnızca direkt mesajlar okunur. Hesabınızda paylaşım yapmayız, kimseyi takip etmeyiz ve engellemeyiz.',
    '**Client Secret** ve erişim anahtarları şifrelenir ve bir daha kimseye gösterilmez.',
  ],
  problems: [
    {
      title: 'Giriş düğmesine basınca X hata gösteriyor',
      body: 'X uygulamanızdaki geri dönüş adresi bu sayfadakiyle aynı değildir ya da **Client ID** ve **Client Secret** doğru kopyalanmamıştır. Adresi yeniden kopyalayın, değiştirmeden **User authentication settings** içine yapıştırın ve kaydedin.',
    },
    {
      title: 'Bağlanmıyor ve direkt mesaj izninden söz ediyor',
      body: '**User authentication settings** içinde **Read and write and Direct message** seçili değildir. Seçip kaydedin ve X ile yeniden giriş yapın.',
    },
    {
      title: 'Mesajlar kesildi ve kredinin bittiği yazıyor',
      body: 'X konsolunda **Billing**, ardından **Credits** sayfasına gidin ve kredi alın. Harcama sınırı koyduysanız dolup dolmadığına bakın. Sonrasında mesajlar kendiliğinden yeniden gelir; bu arada yazılanlar da ulaşır.',
    },
    {
      title: 'Biri yazmış, ama mesajı Gelen Kutusu’nda yok',
      body: 'İki dakika bekleyin. Yine gelmezse ya o konuşma X Chat ile şifrelenmiştir ve buradan geçmez ya da X bu kişinin size yazmasına izin vermemiştir. X’in ayarlarında **Allow message requests from everyone** seçeneğinin seçili olduğuna bakın.',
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
      body: 'Hayır. 1 Ocak 2027’den itibaren siz ve müşteri X Chat’i kurduysanız konuşmanız şifrelenir ve mesajları bu bağlantıdan gelmez. İşletme hesabında sohbet parolası oluşturmayın. Daha önce oluşturduysanız bu mesajları yalnızca X’in kendisinde görürsünüz.',
    },
    {
      title: 'Ne kadar tutar?',
      body: 'X’in kendisine ödersiniz: okunan her mesaj için yaklaşık 0,01 dolar, gönderilen her mesaj için 0,015 dolar. Güncel fiyatları X konsolunda görürsünüz.',
    },
    {
      title: 'Uygulamayı neden kendim oluşturuyorum?',
      body: 'Çünkü X, mesajların ücretini uygulamanın sahibinden alır. Böylece yalnızca kendi hesabınızın masrafını ödersiniz ve erişimi istediğiniz an kapatırsınız.',
    },
    {
      title: 'Bağlamadan önceki mesajlar da gelir mi?',
      body: 'Hayır. Yalnızca bağladıktan sonra gelen mesajlar gelir.',
    },
    {
      title: 'Yapay zekâ asistanı X’te de yanıt verir mi?',
      body: 'Planınızda varsa ve açıksa evet. X, yanıtların otomatik olduğunun belli olmasını ister: bunu hesabın profil açıklamasına yazın ve hesabı **Settings**, **Your account**, ardından **Automation** bölümünde otomatik olarak işaretleyin.',
    },
    {
      title: 'Kapatmak, bağlantıyı kesmek ve kaldırmak arasındaki fark nedir?',
      body: 'Kapatmak geçicidir: bağlantı kalır, yalnızca hiçbir şey alınmaz ve gönderilmez. Bağlantıyı kesmek erişim anahtarlarını siler; böylece başka bir hesap bağlayabilirsiniz. Kaldırmak aynısını yapar ve eklentiyi de bu çalışma alanından çıkarır. Üçünde de sohbetleriniz ve ayarlarınız kalır.',
    },
  ],
};

export default guide;
