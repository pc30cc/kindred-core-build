import type { PluginGuide } from '../types';

const guide: PluginGuide = {
  benefits: [
    {
      title: 'Mağazanızdan canlı yanıtlar',
      body: 'Fiyat, indirim, stok ve ürün seçenekleri doğrudan mağazadan okunur.',
    },
    {
      title: 'Alıcı yorumları sohbette',
      body: 'Asistan onayladığınız yorumları okur ve yanıtlarında kullanır.',
    },
    {
      title: '“Siparişim nerede?” anında yanıtlanır',
      body: 'Mağazanıza giriş yapmış müşteri kendi sipariş ve iade durumunu sohbette öğrenir.',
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
            'O paketin satırındaki yeşil **Install** düğmesine basın.',
          ],
        },
        {
          label: 'OpenCart 3.0.5',
          body: [
            '**Extensions → Installer** sayfasına gidin, **Upload File** yanındaki mavi **Upload** düğmesine basın ve dosyayı seçin.',
            'Hemen kurulur.',
          ],
        },
      ],
    },
    {
      title: 'Modülü kurup açın',
      body: [
        '**Extensions → Extensions** sayfasına gidin ve üstteki listeden **Modules** seçeneğini seçin.',
        '**{{module}}** modülünü bulun, önce yeşil **Install**, sonra mavi **Edit** düğmesine basın.',
      ],
    },
    {
      title: 'Mağazayı bağlayın',
      body: [
        'Mağazanın yanındaki **{{label}}’a bağlan** düğmesine basın. Adres yazmanız gerekmez.',
        '{{brand}} onay sayfasında bu çalışma alanını seçin ve asistanın neleri okuyabileceğini belirleyin. **Siparişler** ve **Kargo takibi** başlangıçta kapalıdır; asistan “Siparişim nerede?” sorusunu yanıtlasın istiyorsanız açın.',
        'On dakika içinde **Onayla ve bağlan** düğmesine basın.',
        'OpenCart’a geri dönersiniz. Modül kendiliğinden açılmazsa **Modüle dön** düğmesine basın.',
      ],
    },
    {
      title: 'Sohbeti mağazada gösterin',
      body: [
        'Modülde **Bu mağazada sohbet aracını göster** seçeneğini açın. Kendiliğinden kaydedilir.',
        'Temanıza daha önce elle sohbet kodu eklediyseniz onu kaldırın. O kod durdukça asistan giriş yapmış müşteriyi tanımaz.',
        'Birden fazla mağazanız mı var? 4. ve 5. adımları her biri için yineleyin.',
      ],
    },
  ],
  check: [
    'Bu sayfada mağaza **Sağlıklı** görünür. **Bağlantıyı kontrol et** düğmesi bunu o anda dener.',
    'Sitenizde sohbeti açıp ürünlerinizden birinin fiyatını sorun; örneğin “Deri çantanın fiyatı nedir?”',
    'Siparişlere izin verdiyseniz mağazaya bir müşteri olarak giriş yapıp “Siparişim nerede?” diye sorun.',
  ],
  turnOff: [
    'Yapay zekâ asistanı mağazayı okumayı hemen bırakır ve giriş yapmış müşterileri artık tanımaz.',
    'Yeniden açtığınızda tekrar bağlamanız gerekmez. Birden fazla mağazanız varsa her birini ayrı ayrı da açıp kapatabilirsiniz.',
    'Sohbet sitenizde görünmeye devam eder. Kaldırmak için OpenCart modülünde sohbet aracını kapatın.',
  ],
  remove: [
    'Bütün OpenCart mağazalarının bu çalışma alanıyla bağlantısı kesilir ve bağlantı anahtarları burada silinir. Mağazalarda hiçbir şey değişmez.',
    'Sohbetleriniz ve kişileriniz kalır.',
    'İşi OpenCart’ta da tamamlayın: **Extensions → Extensions → Modules** sayfasında **{{module}}** yanındaki **Uninstall** düğmesine basın. 4.1 sürümünde ardından **Extensions → Installer** sayfasında paketin satırında önce **Uninstall**, sonra **Delete** düğmesine basın. O zamana kadar sohbet sitenizde kalır.',
  ],
  update: [
    'Kendiliğinden: modülde **Otomatik güncelle** açık olduğu sürece yeni sürümü modül kendisi kurar. **Güncellemeleri kontrol et** düğmesi yeni sürüm olup olmadığına o anda bakar.',
    '3.0.5 sürümünde elle: yeni sürümü bu sayfadan indirip **Installer** sayfasında yükleyin; eskisinin yerini alır.',
    '4.1 sürümünde elle: yeni sürümü bu sayfadan indirin, örneğin barındırma panelinizin dosya yöneticisiyle sunucunuzdaki `extension/{{code}}/` klasörüne yükleyin ve orada eski dosyaların üzerine çıkarın. Sonra modülü bir kez açın.',
    'Güncellemek için modülü **Uninstall** ile kaldırmayın; bu, bütün mağazaların bağlantısını keser.',
  ],
  hideChat: [
    'OpenCart’ta modülü açın ve o mağazanın yanındaki **Bu mağazada sohbet aracını göster** seçeneğini kapatın.',
    'Mağaza bağlı kalır; sohbeti istediğiniz zaman yeniden gösterebilirsiniz.',
  ],
  shopInChat: [
    'Ürün kartları: **Widget → Alışveriş** bölümünde açın. Asistan bir ürününüzün adını andığında resmi, fiyatı ve stok durumu yanıtın altında, sayfasının bağlantısıyla gösterilir.',
    'Sepete ekleme: bunu da **Widget → Alışveriş** bölümünde açın. Sonra OpenCart’ta **{{module}}** modülünü açın, **Ziyaretçiler sohbetten sepetlerine ürün ekleyebilsin** seçeneğini açıp **Değişiklikleri kaydet** düğmesine basın. Son olarak bu sayfada **Bağlantıyı kontrol et** düğmesine basın. Modülün 1.2.0 veya daha yeni bir sürümü gerekir.',
    'Ziyaretçi seçenekleri belirler ve onaylar; fiyat ve stok o anda mağazanıza sorulur. Ürün, ziyaretçinin kendi sepetine girer. Asistan kendiliğinden bir şey eklemez; sipariş ve ödeme her zamanki gibi mağazanızda yapılır.',
    'Seçeneklerinden fazlasını isteyen bir ürün, örneğin bir dosya veya tarih, kendi sayfasında sipariş edilir. Kartı o sayfayı açar.',
    'İndirim kodları: kodu önce OpenCart’ta oluşturun, sonra aynısını **Widget → Alışveriş** bölümüne yazın. Biz onu denetlemeyiz ve sepete uygulamayız: ziyaretçi kopyalar.',
    'Bunların her biri yalnızca planınız içeriyorsa vardır.',
  ],
  limits: [
    'Her mağaza ayrı bağlanır. Bir çalışma alanına birden fazla OpenCart mağazası bağlayabilirsiniz.',
    'Asistan yalnızca okur. Sipariş vermez, iptal etmez, para iadesi yapmaz ve kupon oluşturmaz.',
    'Sipariş bilgisi yalnızca mağazanıza giriş yapmış müşteriye söylenir. Üye olmadan alışveriş yapan biri sohbette sipariş durumunu öğrenemez.',
    'Sipariş yanıtları planınıza da bağlıdır. Planınız kapsamıyorsa bu sayfada yanında **Planınızda yok** yazar.',
    'OpenCart bir siparişin ödenip ödenmediğini ayrıca kaydetmez; asistan yalnızca siparişin kendi durumunu söyler.',
    'OpenCart’ta takip kodu için ayrı bir alan yoktur. Sipariş geçmişine kayıt eklerken kodu **Comment** alanına yazıp **Notify Customer** kutusunu işaretleyin; asistan onu o siparişin ayrıntılarıyla birlikte okur.',
    'Değişen fiyat veya stok yaklaşık bir dakika, yeni bir yorum 5, yeni bir kategori 10 dakika içinde yanıtlara yansır.',
    '4.0 sürümü ve 3.0.5’ten eski sürümler desteklenmez.',
  ],
  privacy: [
    'Ürünler ve siparişler kopyalanmaz. Biri sorduğunda mağazadan okunur.',
    'Giriş yapmış müşterinin adı, e-postası ve telefonu sohbetle birlikte gelir; ekibiniz kiminle konuştuğunu bilir.',
    'Yalnızca onayladığınız yorumlar okunur: puan, metin, tarih ve alıcının yazdığı ad. E-postası okunmaz.',
    'Şifreler ve kart bilgileri hiçbir zaman okunmaz. Bağlantı anahtarı şifrelenir.',
  ],
  problems: [
    {
      title: 'OpenCart dosya türünün geçersiz olduğunu söylüyor (Invalid file type)',
      body: 'Dosyanın adı değişmiş veya dosya arşivden çıkarılmış. İndirilenler klasöründeki eski dosyayı silin, yeniden indirin ve hiç değiştirmeden yükleyin.',
    },
    {
      title: 'OpenCart paketin zaten bulunduğunu söylüyor (Extension already installed veya File already exist)',
      body: 'Paket daha önce yüklenmiş. Henüz kurmadıysanız **Extensions → Installer** sayfasında kendi satırındaki yeşil **Install** düğmesine basın. Güncelliyorsanız bu kılavuzdaki elle güncelleme adımlarını izleyin.',
    },
    {
      title: 'Bağlanma düğmesine basılamıyor',
      body: 'Mağazanın adresi `https://` ile başlamıyor. Ana mağazanın adresi OpenCart’ın iki `config.php` dosyasında (ana klasörde ve yönetim klasöründe), diğer mağazalarınki **System → Settings** sayfasındadır. Düzeltip modülü yeniden açın. Bunu barındırma şirketiniz yapabilir.',
    },
    {
      title: 'Bağlantı tamamlanmıyor',
      body: 'Düğmeye bastıktan sonra bağlantıyı onaylamak için on dakikanız var. Bu tarayıcıda panele giriş yapın ve modülden yeniden başlayın. Mesajda `storage` klasörü geçiyorsa barındırma şirketinizden onu yazılabilir yapmasını isteyin. Sonuç sayfasında `store_already_connected` yazıyorsa mağaza başka bir çalışma alanına bağlıdır; önce orada bağlantısını kesin.',
    },
    {
      title: 'Mağaza “Ulaşılamıyor” görünüyor',
      body: 'Sitenizi mobil veri kullanan bir telefonda açın; açılmalı ve bakım modunda olmamalı. Modülde **Asistan etkin** seçeneği açık olmalı. Site Cloudflare’in veya bir güvenlik duvarının arkasındaysa isteklerimize orada izin verin. Yurt dışından erişim de kapalı olmamalı. Son olarak bu sayfada **Bağlantıyı kontrol et** düğmesine basın.',
    },
    {
      title: 'Sitenizin adresinin değiştiği yazıyor',
      body: 'Site başka bir adrese taşınmış veya bu, mağazanın bir kopyası. Modülde o mağazanın yanındaki **Yeniden bağlan** düğmesine basın.',
    },
    {
      title: 'Bağlantı anahtarı kabul edilmiyor',
      body: 'Genellikle yedekten dönünce olur ya da sunucunun saati 5 dakikadan fazla kaymıştır. Saati düzeltin, sonra modülde o mağazanın yanındaki **Yeniden bağlan** düğmesine basın.',
    },
    {
      title: 'Sohbet sitede görünmüyor',
      body: 'Modülde o mağaza için sohbet aracının açık olduğuna bakın. Panelde **Widget → Alan adları** bölümünde bir listeniz varsa mağazanın alan adı da orada olmalı. Son olarak temanın önbelleğini temizleyin.',
    },
    {
      title: 'Asistan, giriş yapmış müşteriden yeniden giriş yapmasını istiyor',
      body: 'Ya daha önce elle eklediğiniz sohbet kodu hâlâ temadadır ya da sitenin önbelleği ona ziyaretçi sayfasını gösteriyordur. Kodu kaldırın ve hesap sayfalarını önbelleğin dışında tutun.',
    },
    {
      title: 'Asistan siparişler veya yorumlar hakkında yanıt vermiyor',
      body: 'Her biri iki yerde açık olmalı: bu sayfada ve modülde (**Müşterinin kendi siparişlerini oku**, **Onaylı yorumları oku**). Modülde birini açtıktan sonra orada **Değişiklikleri kaydet**, burada **Bağlantıyı kontrol et** düğmesine basın. Siparişler için müşterinin mağazaya giriş yapmış olması da gerekir.',
    },
  ],
  faq: [
    {
      title: 'İkinci mağazayı nasıl bağlarım?',
      body: 'Aynı modülde ikinci mağazanın yanındaki bağlanma düğmesine basın. O mağaza ayrı bir OpenCart üzerindeyse paketi önce oraya da kurun.',
    },
    {
      title: 'Biri başkasının siparişini görebilir mi?',
      body: 'Hayır. Yalnızca mağazanıza giriş yapmış müşteriye kendi siparişi söylenir. Sohbete sipariş numarası veya e-posta yazmak yetmez.',
    },
    {
      title: 'Her şeyi mağaza tarafından geçici olarak durdurabilir miyim?',
      body: 'Evet. Modülde **Asistan etkin** seçeneğini kapatıp **Değişiklikleri kaydet** düğmesine basın. Sohbet mağazadan kalkar ve asistan orayı okumayı bırakır. Bu sayfa bunu hemen fark etmeyebilir: kapattıktan veya açtıktan sonra burada **Bağlantıyı kontrol et** düğmesine basın.',
    },
    {
      title: 'Asistan yeni bir ürünü ne zaman bilir?',
      body: 'Genellikle yayınladıktan sonra bir dakika içinde. OpenCart ürünleri kopyalanmaz; yanıtlar mağazanın kendisinden gelir.',
    },
    {
      title: 'Sohbet kodunu siteme ayrıca eklemem gerekir mi?',
      body: 'Hayır. Modül sohbeti kendisi gösterir. Yanında elle eklenmiş bir kod bırakmayın.',
    },
  ],
};

export default guide;
