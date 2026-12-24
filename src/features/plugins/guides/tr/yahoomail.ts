import type { PluginGuide } from '../types';

const guide: PluginGuide = {
  benefits: [
    {
      title: 'Müşteri e-postaları diğer işlerinizin yanında',
      body: 'İşletmenizin Yahoo e-postalarını bu paneldeki E-posta Kutusu bölümünde okur, oradan yanıtlarsınız.',
    },
    {
      title: 'Yanıtlar kendi adresinizden',
      body: 'Yanıtlar aynı Yahoo adresinden, çalışma alanınızın adıyla gider.',
    },
    {
      title: 'Yeni e-postadan haberiniz olur',
      body: '{{brand}} mobil uygulaması yeni e-postayı size bildirir.',
    },
  ],
  requirements: [
    'Müşterilerinizin yazdığı Yahoo hesabı ve bu tarayıcıda o hesapla oturum açabilmeniz.',
    'Planınızın depolama alanında biraz boş yer: yeni e-postalar ve ekleri buraya kopyalanır.',
    'Bu çalışma alanında sahip veya yönetici rolü.',
  ],
  steps: [
    {
      title: 'Yahoo ile oturum açın',
      body: [
        'Aşağıdaki düğme Yahoo’nun kendi oturum açma sayfasını açar. Şifrenizi orada yazarsınız; biz görmeyiz.',
      ],
      slot: 'connect',
    },
    {
      title: 'Erişime izin verin',
      body: [
        'Yahoo, bu panelin e-postalarınızı okumasına ve göndermesine izin verip vermediğinizi sorar. Kabul edin.',
        'Tarayıcınız bu sayfaya kendiliğinden döner. Oturum açmayı 15 dakika içinde ve aynı tarayıcıda tamamlayın.',
      ],
    },
    {
      title: 'E-postalarınızı bekleyin',
      body: [
        'Bir iki dakika sonra gelen kutunuzdaki son 25 e-posta **E-posta Kutusu** bölümünde görünür.',
        'Daha eski e-postalar Yahoo’da kalır. Bundan sonra her yeni e-posta kendiliğinden gelir.',
      ],
    },
    {
      title: 'İlk e-postanızı yanıtlayın',
      body: [
        'Başka bir adresten bu kutuya bir deneme e-postası gönderin.',
        'Panelde göründüğünde açın ve yanıtlayın.',
      ],
    },
  ],
  check: [
    'Bu sayfanın üstünde **Etkin** yazar ve e-posta adresiniz görünür.',
    'Deneme e-postası bir iki dakika içinde **E-posta Kutusu** bölümüne geldi.',
    'Yanıtınız gönderene ulaştı.',
  ],
  turnOff: [
    'Bu posta kutusu panelde kapanır: e-posta okunmaz, gönderilmez ve yeni e-posta kopyalanmaz.',
    'E-postalar her zamanki gibi Yahoo’ya gelmeye devam eder.',
    'Yeniden açtığınızda bu arada gelen e-postalar da okunur. Tekrar oturum açmazsınız.',
  ],
  remove: [
    'Yahoo Mail’inize erişimimiz silinir ve posta kutusu panelden kaldırılır.',
    'E-postalarınız Yahoo’da kalır. Buraya kopyalanmış olanlar da saklanır ve planınızın depolama alanında yer tutmaya devam eder.',
    'Uygulamamızı Yahoo’dan da kaldırmak için Yahoo hesabınızın güvenlik sayfasında **External connections** bölümünü açın.',
  ],
  limits: [
    'Bir çalışma alanına bir Yahoo kutusu bağlanır ve bir kutu yalnızca bir çalışma alanında çalışır.',
    'E-posta Kutusu bölümünü yalnızca bu çalışma alanının sahibi ve yöneticileri görür.',
    'Bağlanınca yalnızca son 25 e-posta gelir. Sonrasında yaklaşık dakikada bir yeni e-postaya bakarız.',
    'Okundu işareti ve yıldızlar yalnızca panelde kalır, Yahoo’ya kaydedilmez.',
    'Yanıtlara dosya ekleyebilirsiniz. Panelden yazdığınız yeni e-postaya şimdilik dosya, bilgi (Cc) veya gizli (Bcc) alıcı eklenemez.',
    'Yapay zekâ asistanı e-postaları okumaz ve yanıtlamaz.',
  ],
  privacy: [
    'Gelen kutunuzdaki yeni e-postalar ve ekleri, panelde okuyabilmeniz için sunucularımıza kopyalanır. Kopyalar planınızın depolama alanını kullanır.',
    'Bağlantıyı kesseniz veya eklentiyi kaldırsanız da bu kopyalar kalır. Silinmesini isterseniz destek ekibine yazın.',
    'Yahoo’daki hiçbir e-postayı silmeyiz veya taşımayız.',
    'Erişim anahtarı şifrelenir ve kimseye gösterilmez.',
  ],
  problems: [
    {
      title: 'Yahoo bu uygulamanın e-postaya erişemeyeceğini söylüyor',
      body: 'Bunu sizin değil, bizim düzeltmemiz gerekir. Lütfen destek ekibine yazın.',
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
      title: 'Yeni e-postalar gelmiyor',
      body: 'Bir iki dakika bekleyin. Gelmezse Yahoo’nun Spam klasörüne bakın. Bu sayfanın üstünde **İlgilenilmeli** yazıyorsa **Yeniden bağlan** düğmesine basın.',
    },
    {
      title: 'E-posta geldi ama eki yok',
      body: 'Planınızın depolama alanı dolmuş. Eski dosyaları silin veya daha büyük bir plana geçin; ekin kendisi Yahoo’da duruyor.',
    },
    {
      title: 'Yanıtın gönderilip gönderilmediği belli değil',
      body: 'Yeniden göndermeden önce Yahoo’nun Gönderilenler klasörüne bakın. E-posta orada yoksa bir kez daha gönderin.',
    },
  ],
  faq: [
    {
      title: 'Yahoo şifremi görüyor musunuz?',
      body: 'Hayır. Yahoo’nun kendi sayfasında oturum açarsınız, biz yalnızca izin alırız. İzni istediğiniz zaman geri alabilirsiniz.',
    },
    {
      title: 'Eski e-postalarım neden yok?',
      body: 'Depolama alanınız dolmasın diye bağlanınca yalnızca son 25 e-posta gelir. Diğerleri Yahoo’da, bıraktığınız yerdedir.',
    },
    {
      title: 'Burada bir e-postaya yıldız koyarsam Yahoo’da da yıldızlı olur mu?',
      body: 'Hayır. Okundu işareti ve yıldızlar yalnızca panelde kalır.',
    },
    {
      title: 'Yapay zekâ asistanı e-postaları yanıtlar mı?',
      body: 'Hayır. E-postaları yalnızca siz okur ve yanıtlarsınız.',
    },
    {
      title: 'Hem Gmail’i hem Yahoo Mail’i bağlayabilir miyim?',
      body: 'Evet. İkisi de bağlıyken E-posta Kutusu bölümünün üstünden hangi kutunun gösterileceğini seçersiniz.',
    },
  ],
};

export default guide;
