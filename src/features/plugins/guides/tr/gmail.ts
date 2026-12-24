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
      body: '{{brand}} mobil uygulaması yeni e-postayı bildirir; göndereni ve metni yazmaz, kilit ekranınızda bir şey görünmez.',
    },
  ],
  requirements: [
    'Müşterilerinizin yazdığı Gmail veya Google Workspace hesabı ve bu tarayıcıda o hesapla oturum açabilmeniz.',
    'Hesabı bir şirket veya okul yönetiyorsa, Google Workspace yöneticisinin önce uygulamamıza izin vermesi gerekebilir. Nasıl yapılacağı bu kılavuzun sonlarında yazıyor.',
    'Bu çalışma alanında sahip veya yönetici rolü.',
  ],
  steps: [
    {
      title: 'Google ile oturum açın',
      body: [
        'Aşağıdaki düğme Google’ın kendi oturum açma sayfasını açar. Şifrenizi orada yazarsınız; biz görmeyiz.',
      ],
      slot: 'connect',
    },
    {
      title: 'Doğru hesabı seçin',
      body: [
        'Google bu tarayıcıda kullandığınız hesapları listeler.',
        'İşletmenizin posta kutusu listede yoksa **Use another account** seçeneğine basın ve o hesapla oturum açın.',
      ],
    },
    {
      title: 'İki izni de verin',
      body: [
        'Google iki izin gösterir: biri e-postalarınızı okumak ve yönetmek, diğeri göndermek için. İkisini de işaretleyip **Continue** düğmesine basın.',
        'Tarayıcınız bu sayfaya kendiliğinden döner. Oturum açmayı 15 dakika içinde ve aynı tarayıcıda tamamlayın.',
      ],
    },
    {
      title: 'İlk e-postanızı yanıtlayın',
      body: [
        'Menüden **E-posta Kutusu** bölümünü açın. Mevcut e-postalarınız baştan itibaren oradadır.',
        'Başka bir adresten bu kutuya bir deneme e-postası gönderin, panelde açın ve yanıtlayın.',
      ],
    },
  ],
  check: [
    'Bu sayfanın üstünde **Etkin** yazar ve e-posta adresiniz görünür.',
    '**E-posta Kutusu** bölümünde Gmail’deki e-postaların aynısını görürsünüz.',
    'Deneme e-postası bir dakika içinde panelde göründü ve yanıtınız gönderene ulaştı.',
  ],
  turnOff: [
    'Bu posta kutusu panelde kapanır: e-posta okunmaz, gönderilmez ve yeni e-posta bildirilmez.',
    'E-postalar her zamanki gibi Gmail’inize gelmeye devam eder. Hiçbir şey kaybolmaz.',
    'Erişim izni saklanır; yeniden açtığınızda tekrar oturum açmanız gerekmez.',
  ],
  remove: [
    'Gmail’inize erişimimiz silinir ve posta kutusu panelden kaldırılır.',
    'E-postalarınız Gmail’de kalır. Orada hiçbir şey silinmez veya taşınmaz.',
    'Daha sonra yeniden gerekirse Google ile baştan oturum açarsınız.',
  ],
  limits: [
    'Bir çalışma alanına bir Gmail kutusu bağlanır ve bir kutu yalnızca bir çalışma alanında çalışır.',
    'E-posta Kutusu bölümünü yalnızca bu çalışma alanının sahibi ve yöneticileri görür.',
    'Yanıtlara dosya ekleyebilirsiniz; bir e-postanın bütün ekleri birlikte en fazla 20 MB olabilir.',
    'Panelden yazdığınız yeni e-postaya şimdilik dosya, bilgi (Cc) veya gizli (Bcc) alıcı eklenemez. Tümünü yanıtlama ve iletme yalnızca Gmail’de yapılır.',
    'Web paneli Gmail’in gelen kutusunu gösterir. Spam ve arşivlenmiş e-postalar Gmail’dedir.',
    'Yapay zekâ asistanı e-postaları okumaz ve yanıtlamaz.',
  ],
  privacy: [
    'İzninizle {{brand}} bu kutuyu okur, e-postaları okundu veya yıldızlı olarak işaretler ve adresinizden e-posta gönderir. Hepsi bu: hiçbir e-postayı silmeyiz veya taşımayız.',
    'E-postalarınızın metni, gönderenler ve ekler sunucularımızda saklanmaz.',
    'Tarayıcınız açtıklarınızın bir kopyasını en fazla 7 gün, yalnızca o cihazda tutar. Çıkış yaptığınızda veya bağlantıyı kestiğinizde silinir.',
    'Bizim sakladığımız, posta kutusunun adresi ve erişim anahtarıdır. Anahtar şifrelenir ve kimseye gösterilmez.',
  ],
  problems: [
    {
      title: 'Google, kuruluş yöneticinizin erişimi engellediğini söylüyor',
      body: 'Bu hesabı bir kuruluş yönetiyor ve hata `admin_policy_enforced` olarak geliyor. Google Workspace yöneticisi [Admin console](https://admin.google.com) sayfasını açar, **Security → Access and data control → API controls** bölümüne gider ve **App access control** içinde uygulamamızı **Trusted** yapar. Ardından yeniden bağlanın.',
    },
    {
      title: 'Google bu uygulamayı doğrulamadığını belirtiyor',
      body: 'Uyarı bizim uygulamamızla ilgilidir, hesabınızla değil. Devam etmeden önce destek ekibine yazın; durumu size bildirelim.',
    },
    {
      title: 'Oturum açtıktan sonra bir iznin eksik olduğunu söylüyor',
      body: 'Google’ın sayfasında iki Gmail kutusundan biri işaretlenmemiş. **Google ile bağlan** düğmesine yeniden basın ve ikisini de işaretleyin.',
    },
    {
      title: 'Oturum açma süresinin dolduğunu söylüyor',
      body: 'Oturum açma 15 dakika içinde, aynı tarayıcıda ve aynı panel hesabıyla tamamlanmalıdır. Bu sayfadan yeniden başlayın.',
    },
    {
      title: 'Kutunun başka bir çalışma alanına bağlı olduğunu söylüyor',
      body: 'Bir posta kutusu yalnızca bir çalışma alanında çalışır. Diğer çalışma alanında bağlantısını kesin veya burada başka bir kutu bağlayın.',
    },
    {
      title: 'Çalışıyordu, şimdi erişimin geri alındığını söylüyor',
      body: 'Genellikle Google şifresi değişince veya Google hesabındaki erişim kaldırılınca olur. **Yeniden bağlan** düğmesine basın ve aynı kutuyu seçin.',
    },
    {
      title: 'Gmail’de olan bir e-posta panelde yok',
      body: 'Spam’deki, arşivdeki veya başka bir klasördeki e-postalar burada görünmez. E-postayı Gmail’de gelen kutusuna geri taşıyın.',
    },
    {
      title: 'E-posta gönderilmiyor',
      body: 'Eklerin boyutuna bakın; hepsi birlikte 20 MB’ın altında olmalı. Bugün çok e-posta gönderdiyseniz Gmail’in kendi günlük sınırına ulaşmış olabilirsiniz; yarına kadar bekleyin.',
    },
  ],
  faq: [
    {
      title: 'Gmail şifremi görüyor musunuz?',
      body: 'Hayır. Google’ın kendi sayfasında oturum açarsınız, biz yalnızca izin alırız. İzni istediğiniz zaman buradan veya Google hesabınızın ayarlarından geri alabilirsiniz.',
    },
    {
      title: 'Kendi alan adımızdaki şirket e-postasını bağlayabilir miyim?',
      body: 'Alan adınızın e-postası Google Workspace üzerindeyse evet. Barındırma hizmetinin veya başka servislerin e-postası bu yolla bağlanmaz.',
    },
    {
      title: 'Gmail’in kendisinde yanıt verirsem panelde görünür mü?',
      body: 'Evet. İkisi de aynı kutuyu gösterir; Gmail’de yazdığınız yanıt buradaki aynı konuşmada yer alır.',
    },
    {
      title: 'Yapay zekâ asistanı e-postaları yanıtlar mı?',
      body: 'Hayır. E-postaları yalnızca siz okur ve yanıtlarsınız.',
    },
    {
      title: 'Kaç Gmail kutusu bağlayabilirim?',
      body: 'Her çalışma alanında bir tane. Başka bir kutu bağlamak için önce mevcut bağlantıyı kesin veya başka bir çalışma alanı kullanın.',
    },
    {
      title: 'Gmail bağlantısını kesersem Search Console da kopar mı?',
      body: 'Hayır. Aynı Google hesabını SEO bölümünde Search Console’a da bağladıysanız o bağlantı kalır.',
    },
  ],
};

export default guide;
