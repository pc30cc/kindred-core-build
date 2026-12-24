import type { PluginGuide } from '../types';

const guide: PluginGuide = {
  benefits: [
    {
      title: 'Müşteri e-postaları diğer işlerinizin yanında',
      body: 'İşletmenizin Gmail e-postalarını bu paneldeki E-posta Kutusu bölümünde okur, oradan yanıtlarsınız.',
    },
    {
      title: 'Yanıtlar kendi adresinizden',
      body: 'Yanıtlar aynı Gmail adresinden, çalışma alanınızın adıyla gider ve Gmail’in Gönderilmiş Postalar klasöründe de kalır.',
    },
    {
      title: 'E-postalarınız Gmail’de kalır',
      body: 'Posta kutunuz Gmail’den canlı okunur. E-postalarınızın kopyası sunucularımızda tutulmaz.',
    },
    {
      title: 'Yeni e-postadan haberiniz olur',
      body: '{{brand}} mobil uygulaması yeni e-postayı bildirir. Bildirimde gönderen ve metin yer almaz; kilit ekranınızda kimse bunları okuyamaz.',
    },
  ],
  requirements: [
    'Müşterilerinizin yazdığı Gmail veya Google Workspace hesabı. Bu tarayıcıda o hesaba giriş yapabilmelisiniz.',
    'Hesabı bir şirket veya okul yönetiyorsa, Google Workspace yöneticisinin önce uygulamamıza izin vermesi gerekebilir. Nasıl yapılacağı kılavuzun **Bir sorun olursa** bölümünde yazıyor.',
    'Bu çalışma alanında sahip veya yönetici rolü.',
  ],
  steps: [
    {
      title: 'Google ile giriş yapın',
      body: [
        'Eklentiyi henüz kurmadıysanız önce bu sayfanın üstündeki **Kur** düğmesine basın.',
        '**Google ile bağlan** düğmesi Google’ın kendi giriş sayfasını açar. Şifrenizi orada yazarsınız; biz görmeyiz.',
      ],
      slot: 'connect',
    },
    {
      title: 'Doğru hesabı seçin',
      body: [
        'Google bu tarayıcıda kullandığınız hesapları listeler. Müşterilerinizin yazdığı hesabı seçin.',
        'Hesap listede yoksa **Use another account** (Başka bir hesap kullan) seçeneğine basın ve o hesapla giriş yapın.',
      ],
    },
    {
      title: 'İki izni de verin',
      body: [
        'Google iki izin gösterir: **Read, compose, and send emails from your Gmail account** (e-postalarınızı okumak, yazmak ve göndermek) ve **Send email on your behalf** (sizin adınıza e-posta göndermek).',
        'İkisini de işaretleyip **Continue** (Devam) düğmesine basın.',
        'Tarayıcınız bu sayfaya kendiliğinden döner ve durum **Etkin** olur. Girişi 15 dakika içinde ve aynı tarayıcıda tamamlayın.',
      ],
    },
    {
      title: 'İlk e-postanızı yanıtlayın',
      body: [
        'Menüden **E-posta Kutusu** bölümünü açın. Mevcut e-postalarınızı orada hemen görürsünüz.',
        'Başka bir adresten bu kutuya bir deneme e-postası gönderin, panelde açın ve yanıtlayın.',
      ],
    },
  ],
  check: [
    'Bu sayfanın üstünde **Etkin** yazar ve e-posta adresiniz görünür.',
    '**E-posta Kutusu** bölümünde Gmail’in gelen kutusundaki e-postaların aynısını görürsünüz.',
    'Deneme e-postası bir dakika içinde panelde göründü ve yanıtınız gönderene ulaştı.',
  ],
  turnOff: [
    'Bu posta kutusu panelde kapanır: e-posta okunmaz, gönderilmez ve yeni e-posta bildirilmez.',
    'E-postalar her zamanki gibi Gmail’inize gelmeye devam eder. Hiçbir şey kaybolmaz.',
    'Erişim izni saklanır; yeniden açtığınızda tekrar giriş yapmanız gerekmez.',
  ],
  remove: [
    'Gmail’inize erişimimiz sona erer ve posta kutusu panelden kaldırılır.',
    'E-postalarınız Gmail’de kalır. Orada hiçbir şey silinmez ve taşınmaz.',
    'Daha sonra yeniden gerekirse Google ile baştan giriş yaparsınız.',
  ],
  limits: [
    'Bir çalışma alanına bir Gmail kutusu bağlanır ve bir kutu yalnızca bir çalışma alanında çalışır.',
    'E-posta Kutusu bölümünü yalnızca bu çalışma alanının sahibi ve yöneticileri görür.',
    'Yanıtlara dosya ekleyebilirsiniz; bir e-postanın bütün ekleri birlikte en fazla 20 MB olabilir.',
    'Web panelinde yeni e-postaya şimdilik dosya, bilgi (Cc) veya gizli (Bcc) alıcı ekleyemez, tümünü yanıtlayamaz ve e-posta iletemezsiniz. Bunların hepsini {{brand}} mobil uygulamasında veya Gmail’in kendisinde yapabilirsiniz.',
    'Web paneli yalnızca Gmail’in gelen kutusunu gösterir. Spam, arşiv ve diğer klasörleri {{brand}} mobil uygulamasında veya Gmail’in kendisinde görürsünüz.',
    'Yapay zekâ asistanı e-postaları okumaz ve yanıtlamaz.',
  ],
  privacy: [
    'İzninizle {{brand}} bu kutuyu okur, e-postaları okundu veya yıldızlı olarak işaretler ve adresinizden e-posta gönderir. Hepsi bu: hiçbir e-postayı silmeyiz ve taşımayız.',
    'E-postalarınızın metni, gönderenler ve ekler sunucularımızda saklanmaz.',
    'Tarayıcınız açtıklarınızın bir kopyasını en fazla 7 gün, yalnızca o cihazda tutar. Çıkış yaptığınızda veya bağlantıyı kestiğinizde silinir.',
    'Bizim sakladığımız, posta kutusunun adresi ve erişim anahtarıdır. Anahtar şifrelenir ve kimseye gösterilmez.',
  ],
  problems: [
    {
      title: 'Google, kuruluş yöneticinizin erişimi engellediğini söylüyor',
      body: 'Bu hesabı bir kuruluş yönetiyor ve hata `admin_policy_enforced` olarak geliyor. Google Workspace yöneticisi [Admin console](https://admin.google.com) sayfasını açar, **Security → Access and data control → API controls** bölümüne gider, **App access control** altındaki uygulama listesini açar, uygulamamızı Google’ın size gösterdiği adla ekler ve **Trusted** yapar. Değişikliğin etkili olması 24 saati bulabilir. Ardından yeniden bağlanın.',
    },
    {
      title: 'Google bu uygulamayı doğrulamadığını belirtiyor',
      body: 'Uyarı bizim uygulamamızla ilgilidir, hesabınızla değil. Devam etmeden önce destek ekibimizle iletişime geçin.',
    },
    {
      title: 'Giriş yaptıktan sonra izinlerden birinin verilmediği yazıyor',
      body: 'Google’ın sayfasında iki izinden biri işaretlenmemiş. **Google ile bağlan** düğmesine yeniden basın ve ikisini de işaretleyin.',
    },
    {
      title: 'Giriş süresinin dolduğu yazıyor',
      body: 'Giriş 15 dakika içinde, aynı tarayıcıda ve aynı panel hesabıyla tamamlanmalıdır. Bu sayfadan yeniden başlayın.',
    },
    {
      title: 'Posta kutusunun başka bir çalışma alanında bağlı olduğu yazıyor',
      body: 'Bir posta kutusu yalnızca bir çalışma alanında çalışır. Diğer çalışma alanındaki bağlantısını kesin veya buraya başka bir posta kutusu bağlayın.',
    },
    {
      title: 'Çalışıyordu, şimdi erişimin geri alındığı yazıyor',
      body: 'Genellikle Google şifresi değişince veya Google hesabındaki erişim kaldırılınca olur. **Yeniden bağlan** düğmesine basın ve aynı kutuyu seçin. Birkaç gün içinde yeniden olursa destek ekibimizle iletişime geçin.',
    },
    {
      title: 'Gmail’de olan bir e-posta panelde yok',
      body: 'Web paneli yalnızca gelen kutusunu gösterir. E-posta Spam’de, arşivde veya başka bir klasördeyse {{brand}} mobil uygulamasında açın ya da Gmail’de gelen kutusuna geri taşıyın.',
    },
    {
      title: 'E-posta gönderilmiyor',
      body: 'Eklerin boyutunu kontrol edin; hepsi birlikte en fazla 20 MB olabilir. Bugün çok e-posta gönderdiyseniz Gmail’in kendi günlük sınırına ulaşmış olabilirsiniz; yarına kadar bekleyin.',
    },
  ],
  faq: [
    {
      title: 'Gmail şifremi görüyor musunuz?',
      body: 'Hayır. Google’ın kendi sayfasında giriş yaparsınız, biz yalnızca izin alırız. İzni istediğiniz zaman buradan veya Google hesabınızın ayarlarından geri alabilirsiniz.',
    },
    {
      title: 'Kendi alan adımızdaki şirket e-postasını bağlayabilir miyim?',
      body: 'Alan adınızın e-postası Google Workspace üzerindeyse evet. Barındırma şirketinizin veya başka bir hizmetin e-postası bu yolla bağlanamaz.',
    },
    {
      title: 'Gmail’in kendisinde yanıt verirsem panelde görünür mü?',
      body: 'Evet. İkisi de aynı kutuyu gösterir; Gmail’de yazdığınız yanıt buradaki aynı yazışmada yer alır.',
    },
    {
      title: 'Yapay zekâ asistanı e-postaları yanıtlar mı?',
      body: 'Hayır. E-postaları yalnızca siz okur ve yanıtlarsınız.',
    },
    {
      title: 'Kaç Gmail kutusu bağlayabilirim?',
      body: 'Her çalışma alanında bir tane. Başka bir kutu bağlamak için önce bu sayfada **Bağlantıyı kes** düğmesine basın veya başka bir çalışma alanı kullanın.',
    },
    {
      title: 'Gmail bağlantısını kesersem Search Console bağlantısı da kesilir mi?',
      body: 'Hayır. Aynı Google hesabını SEO bölümünde Search Console’a da bağladıysanız o bağlantı kalır.',
    },
  ],
};

export default guide;
