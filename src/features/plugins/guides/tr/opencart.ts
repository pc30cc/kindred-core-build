import type { PluginGuide } from '../types';

const guide: PluginGuide = {
  benefits: [
    {
      title: 'Mağazanızdan canlı yanıtlar',
      body: 'Fiyat, indirim, stok ve ürün seçenekleri, soru geldiği anda mağazadan okunur.',
    },
    {
      title: 'Alıcı yorumları sohbette',
      body: 'Asistan onayladığınız yorumları okur ve yanıtlarında kullanır; yazanın adını söylemez.',
    },
    {
      title: '“Siparişim nerede?” anında yanıtlanır',
      body: 'Mağazanızda oturum açmış müşteri kendi sipariş ve iade durumunu sohbette öğrenir.',
    },
    {
      title: 'Birden çok mağaza, tek panel',
      body: 'OpenCart’ınızda birden fazla mağaza varsa her birini ayrı bağlar, ayrı açıp kapatırsınız.',
    },
  ],
  requirements: [
    'OpenCart `4.1.x` veya `3.0.5.x` ve PHP 8.1 veya üstü. Sürüm, OpenCart yönetim sayfasının altında yazar.',
    'Mağazanın adresi `https://` ile başlamalı.',
    'OpenCart kullanıcınızın uzantıları (Extensions) değiştirme izni olmalı.',
    'Bu tarayıcıda {{brand}} hesabınıza bu çalışma alanının sahibi veya yöneticisi olarak giriş yapmış olmalısınız.',
  ],
  steps: [
    {
      title: 'Sürümünüzün paketini indirin',
      body: [
        'Dosyayı açmayın ve adını değiştirmeyin. Tarayıcı adına “(1)” eklediyse eski dosyayı silip yeniden indirin.',
      ],
      slot: 'download',
    },
    {
      title: 'Paketi OpenCart’a yükleyin',
      variants: [
        {
          label: 'OpenCart 4.1',
          body: [
            '**Extensions → Installer** sayfasına gidin, sayfanın üstündeki mavi yükleme düğmesine basın ve dosyayı seçin.',
            'O paketin satırında **Install** düğmesine basın.',
          ],
        },
        {
          label: 'OpenCart 3.0.5',
          body: [
            '**Extensions → Installer** sayfasına gidin, **Upload File** düğmesine basın ve dosyayı seçin.',
            'Hemen kurulur.',
          ],
        },
      ],
    },
    {
      title: 'Modülü kurup açın',
      body: [
        '**Extensions → Extensions** sayfasına gidin ve üstteki listeden **Modules** seçeneğini seçin.',
        '**{{module}}** modülünü bulun, önce **Install**, sonra **Edit** düğmesine basın.',
      ],
    },
    {
      title: 'Mağazayı bağlayın',
      body: [
        'Mağazanın yanındaki **{{label}}’a bağlan** düğmesine basın. Yazılacak bir adres yoktur.',
        '{{brand}} onay sayfasında bu çalışma alanını seçin, asistanın neleri okuyabileceğini belirleyin ve **Onayla ve bağlan** düğmesine basın. Bunun için on dakikanız var.',
        'OpenCart’a geri dönersiniz. Modül kendiliğinden açılmazsa **Modüle dön** düğmesine basın.',
      ],
    },
    {
      title: 'Sohbeti mağazada gösterin',
      body: [
        'Modülde **Bu mağazada sohbet aracını göster** seçeneğini açın. Kendiliğinden kaydedilir.',
        'Temanıza daha önce elle sohbet kodu eklediyseniz onu kaldırın. O kod durdukça asistan oturum açmış müşteriyi tanımaz.',
        'Birden fazla mağazanız mı var? 4. ve 5. adımları her biri için yineleyin.',
      ],
    },
  ],
  check: [
    'Bu sayfada mağaza **Sağlıklı** görünür. **Bağlantıyı kontrol et** düğmesi bunu o anda dener.',
    'Sitenizde sohbeti açıp bir ürünün fiyatını veya stoğunu sorun.',
    'Siparişlere izin verdiyseniz mağazada bir müşteri olarak oturum açıp “Son siparişim nerede?” diye sorun.',
  ],
  turnOff: [
    'Yapay zekâ asistanı OpenCart mağazalarınızı okumayı hemen bırakır ve oturum açmış müşterileri tanımaz.',
    'Bağlantı ve ayarlar kalır. Birden fazla mağazanız varsa her birinin kendi anahtarı da vardır.',
    'Sohbet sitenizde görünmeye devam eder. Kaldırmak için OpenCart modülünde sohbet aracını kapatın.',
  ],
  remove: [
    'Bütün OpenCart mağazalarının bu çalışma alanıyla bağlantısı kesilir ve bağlantı anahtarları burada silinir. Mağazalarda hiçbir şey değişmez.',
    'Konuşmalarınız ve kişileriniz kalır.',
    'İşi OpenCart’ta da tamamlayın: **Extensions → Extensions → Modules** sayfasında **{{module}}** yanındaki **Uninstall** düğmesine basın. 4.1 sürümünde ardından paketi **Installer** sayfasından da silin. O zamana kadar sohbet sitenizde kalır.',
  ],
  update: [
    'Kendiliğinden: modülde **Otomatik güncelle** açık olduğu sürece yeni sürüm kendisi kurulur. **Güncellemeleri kontrol et** düğmesi o anda bakar.',
    '3.0.5 sürümünde elle: yeni dosyayı **Installer** sayfasında yükleyin; eskisinin yerini alır.',
    '4.1 sürümünde elle: yeni dosyanın içeriğini sunucunuzda `extension/{{code}}/` üzerine kopyalayın.',
    'Güncellemek için modülü **Uninstall** ile kaldırmayın; bu, bütün mağazaların bağlantısını keser.',
  ],
  hideChat: [
    'OpenCart’ta modülü açın ve o mağazanın yanındaki **Bu mağazada sohbet aracını göster** seçeneğini kapatın.',
    'Mağaza bağlı kalır; sohbeti istediğiniz zaman yeniden gösterebilirsiniz.',
  ],
  limits: [
    'Her mağaza ayrı bağlanır. Bir çalışma alanına birden fazla OpenCart mağazası bağlayabilirsiniz.',
    'Asistan yalnızca okur. Sipariş vermez, iptal etmez, para iadesi yapmaz ve kupon oluşturmaz.',
    'Sipariş bilgisi yalnızca mağazanızda oturum açmış müşteriye söylenir. Üye olmadan alışveriş yapan biri sohbette sipariş durumunu öğrenemez.',
    'Sipariş yanıtları planınıza da bağlıdır. Planınız kapsamıyorsa bu sayfada yanında **Planınızda yok** yazar.',
    'OpenCart bir siparişin ödenip ödenmediğini ayrıca kaydetmez; asistan yalnızca siparişin kendi durumunu söyler.',
    '4.0 sürümü ve 3.0.5’ten eski sürümler desteklenmez.',
  ],
  privacy: [
    'Ürünler ve siparişler kopyalanmaz. Biri sorduğunda o anda mağazadan okunur.',
    'Oturum açmış müşterinin adı, e-postası ve telefonu sohbetle birlikte gelir; ekibiniz kiminle konuştuğunu bilir.',
    'Yalnızca onayladığınız yorumlar okunur; yazanın adı ve e-postası okunmaz.',
    'Şifreler ve kart bilgileri hiçbir zaman okunmaz. Bağlantı anahtarı şifrelenir.',
  ],
  problems: [
    {
      title: 'OpenCart dosya türünün geçersiz olduğunu söylüyor (Invalid file type)',
      body: 'Dosyanın adı değişmiş veya dosya arşivden çıkarılmış. İndirilenler klasöründeki eski dosyayı silin, yeniden indirin ve hiç değiştirmeden yükleyin.',
    },
    {
      title: 'OpenCart dosyanın zaten bulunduğunu söylüyor (File already exist)',
      body: 'Paket daha önce yüklenmiş. **Extensions → Installer** sayfasında kendi satırından kurun; güncelliyorsanız bu kılavuzdaki elle güncelleme yolunu izleyin.',
    },
    {
      title: 'Bağlanma düğmesine basılamıyor',
      body: 'Mağazanın adresi `https://` ile başlamıyor. Mağaza ayarlarında ve OpenCart’ın yapılandırma dosyasında düzeltip modülü yeniden açın.',
    },
    {
      title: 'Bağlantı tamamlanmıyor',
      body: 'Düğmeye basmanızdan onaya kadar on dakikanız var. Bu tarayıcıda panele giriş yapın ve modülden yeniden başlayın. Mesajda `storage` klasörü geçiyorsa barındırma şirketinizden onu yazılabilir yapmasını isteyin.',
    },
    {
      title: 'Mağaza “Ulaşılamıyor” görünüyor',
      body: 'Sitenin dışarıdan açıldığını ve bakım modunda olmadığını kontrol edin. Modülde **Asistan etkin** seçeneği açık olmalı. Site Cloudflare’in veya bir güvenlik duvarının arkasındaysa isteklerimize orada izin verin.',
    },
    {
      title: 'Mağazanın adresinin değiştiğini söylüyor',
      body: 'Site başka bir adrese taşınmış veya bu, mağazanın bir kopyası. Modülde o mağazanın yanındaki **Yeniden bağlan** düğmesine basın.',
    },
    {
      title: 'Sohbet sitede görünmüyor',
      body: 'Modülde o mağaza için sohbet aracının açık olduğuna bakın. Panelde **Widget → Alan adları** bölümünde bir listeniz varsa mağazanın alan adı da orada olmalı. Son olarak temanın önbelleğini temizleyin.',
    },
    {
      title: 'Asistan, oturum açmış müşteriden giriş yapmasını istiyor',
      body: 'Ya daha önce elle eklediğiniz sohbet kodu hâlâ temadadır ya da sitenin önbelleği ona ziyaretçi sayfasını gösteriyordur. Kodu kaldırın ve hesap sayfalarını önbelleğin dışında tutun.',
    },
  ],
  faq: [
    {
      title: 'İkinci mağazayı nasıl bağlarım?',
      body: 'Aynı modülde ikinci mağazanın yanındaki bağlanma düğmesine basın. O mağaza ayrı bir OpenCart üzerindeyse paketi önce oraya da kurun.',
    },
    {
      title: 'Biri başkasının siparişini görebilir mi?',
      body: 'Hayır. Yalnızca mağazanızda oturum açmış müşteriye kendi siparişi söylenir. Sohbete sipariş numarası veya e-posta yazmak yetmez.',
    },
    {
      title: 'Her şeyi mağaza tarafından geçici olarak durdurabilir miyim?',
      body: 'Evet. Modülde **Asistan etkin** seçeneğini kapatıp **Değişiklikleri kaydet** düğmesine basın. Sohbet de kalkar ve yeniden açana kadar bu sayfada mağaza “Ulaşılamıyor” görünür.',
    },
    {
      title: 'Yeni bir ürünü ne zaman bilir?',
      body: 'Genellikle yayınladığınız anda. OpenCart ürünleri kopyalanmaz; yanıtlar mağazadan canlı gelir.',
    },
    {
      title: 'Sohbet kodunu siteme ayrıca eklemem gerekir mi?',
      body: 'Hayır. Modül sohbeti kendisi gösterir. Yanında elle eklenmiş bir kod bırakmayın.',
    },
  ],
};

export default guide;
