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
    'Müşterilerinizin yazdığı Yahoo hesabı. Bu tarayıcıda o hesaba giriş yapabilmelisiniz.',
    'Planınızın depolama alanında biraz boş yer: e-postaların ekleri buraya kopyalanır.',
    'Bu çalışma alanında sahip veya yönetici rolü.',
  ],
  steps: [
    {
      title: 'Yahoo ile giriş yapın',
      body: [
        'Eklentiyi henüz kurmadıysanız önce bu sayfanın üstündeki **Kur** düğmesine basın.',
        '**Yahoo ile bağlan** düğmesi Yahoo’nun kendi giriş sayfasını açar. Şifrenizi orada yazarsınız; biz görmeyiz.',
      ],
      slot: 'connect',
    },
    {
      title: 'Erişime izin verin',
      body: [
        'Yahoo, bu panelin e-postalarınızı okumasına ve sizin adınıza göndermesine izin verip vermediğinizi sorar. **Agree** (Kabul ediyorum) düğmesine basın.',
        'Tarayıcınız bu sayfaya kendiliğinden döner ve durum **Etkin** olur. Girişi 15 dakika içinde ve aynı tarayıcıda tamamlayın.',
      ],
    },
    {
      title: 'E-postalarınızı bekleyin',
      body: [
        'Menüden **E-posta Kutusu** bölümünü açın. Bir iki dakika sonra gelen kutunuzdaki son 25 e-posta orada görünür.',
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
    'Yeniden açtığınızda bu arada gelen e-postalar da okunur. Tekrar giriş yapmanız gerekmez.',
  ],
  remove: [
    'Yahoo Mail’inize erişimimiz sona erer ve posta kutusu panelden kaldırılır.',
    'E-postalarınız Yahoo’da kalır. Buraya kopyalanmış olanlar da saklanır; ekleri planınızın depolama alanında yer tutmaya devam eder.',
    'Uygulamamızı Yahoo’dan da kaldırmak için Yahoo hesabınızın güvenlik sayfasında **External connections** (Harici bağlantılar) bölümünü açın ve oradan kaldırın.',
  ],
  limits: [
    'Bir çalışma alanına bir Yahoo kutusu bağlanır ve bir kutu yalnızca bir çalışma alanında çalışır.',
    'E-posta Kutusu bölümünü yalnızca bu çalışma alanının sahibi ve yöneticileri görür.',
    'Bağlanınca yalnızca son 25 e-posta gelir. Sonrasında yeni e-posta gelip gelmediğine yaklaşık dakikada bir bakarız.',
    'Okundu işareti ve yıldızlar yalnızca panelde kalır, Yahoo’ya kaydedilmez.',
    'Yanıtlara dosya ekleyebilirsiniz; Yahoo bir e-postanın bütün ekleri için birlikte en fazla 25 MB kabul eder.',
    'Web panelinde yeni e-postaya şimdilik dosya, bilgi (Cc) veya gizli (Bcc) alıcı ekleyemez, tümünü yanıtlayamaz ve e-posta iletemezsiniz. Bunların hepsini {{brand}} mobil uygulamasında veya Yahoo’nun kendisinde yapabilirsiniz.',
    'Yapay zekâ asistanı e-postaları okumaz ve yanıtlamaz.',
  ],
  privacy: [
    'Gelen kutunuzdaki yeni e-postalar, panelden gönderdikleriniz ve bunların ekleri, panelde okuyabilmeniz için sunucularımızda saklanır. Ekler planınızın depolama alanını kullanır.',
    'Burada saklananlar, bağlantıyı kesseniz veya eklentiyi kaldırsanız da kalır. Silinmesini isterseniz destek ekibimizle iletişime geçin.',
    'Yahoo’nun Spam klasörüne de bakarız ama oradan yalnızca buradaki yazışmalarınıza gelen yanıtları saklarız.',
    'Yahoo’daki hiçbir e-postayı silmeyiz ve taşımayız.',
    'Erişim anahtarı şifrelenir ve kimseye gösterilmez.',
  ],
  problems: [
    {
      title: 'Yahoo bu uygulamanın e-postaya erişemeyeceğini söylüyor',
      body: 'Bunu sizin değil, bizim düzeltmemiz gerekir. Destek ekibimizle iletişime geçin.',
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
      title: 'Yeni e-postalar gelmiyor',
      body: 'Bir iki dakika bekleyin. Gelmezse Yahoo’da Spam klasörüne bakın; e-posta oradaysa gelen kutusuna taşıyın, buraya da gelir. Bu sayfanın üstünde **İlgilenilmeli** yazıyorsa **Yeniden bağlan** düğmesine basın.',
    },
    {
      title: 'E-posta geldi ama eki yok',
      body: 'Planınızın depolama alanı dolu olduğu için ek kopyalanmadı; Yahoo’da duruyor. Eklerin yeniden buraya gelmesi için Bilgi Bankası’ndaki gereksiz dosyaları silin veya daha büyük bir plana geçin.',
    },
    {
      title: 'Bir e-postanın gidip gitmediği belli değil',
      body: 'Yeniden göndermeden önce Yahoo’nun Gönderilenler klasörüne bakın. E-posta orada yoksa bir kez daha gönderin.',
    },
  ],
  faq: [
    {
      title: 'Yahoo şifremi görüyor musunuz?',
      body: 'Hayır. Yahoo’nun kendi sayfasında giriş yaparsınız, biz yalnızca izin alırız. İzni istediğiniz zaman buradan veya Yahoo hesabınızın güvenlik sayfasından geri alabilirsiniz.',
    },
    {
      title: 'Eski e-postalarım neden yok?',
      body: 'Depolama alanınız dolmasın diye bağlanınca yalnızca son 25 e-posta gelir. Diğerleri Yahoo’da, bıraktığınız yerdedir.',
    },
    {
      title: 'Yahoo’nun kendisinde yanıt verirsem panelde görünür mü?',
      body: 'Hayır. Panel yalnızca gelen kutunuza gelenleri ve buradan gönderdiklerinizi gösterir. Yahoo’da yazdığınız yanıt orada kalır.',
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
