import type { PluginGuide } from '../types';

const guide: PluginGuide = {
  benefits: [
    {
      title: 'Gerçek ürünlerinizden yanıtlar',
      body: 'Yapay zekâ asistanı ürünü bulur; fiyat, stok, renk, beden ve alıcı yorumlarıyla ilgili soruları ürünün bağlantısıyla birlikte yanıtlar.',
    },
    {
      title: '“Siparişim nerede?” anında yanıtlanır',
      body: 'Mağazanıza giriş yapmış müşteri, siparişinin durumunu ve varsa kargo takip kodunu sohbette hemen öğrenir.',
    },
    {
      title: 'Kod yazmadan mağazada sohbet',
      body: 'Eklenti sohbet aracını mağazada kendisi gösterir ve giriş yapmış müşteriyi tanır.',
    },
    {
      title: 'Yalnızca okur, neyi okuyacağını siz seçersiniz',
      body: 'Asistanın neleri okuyabileceğine siz karar verirsiniz. Hiçbir ürünü veya siparişi değiştirmez.',
    },
  ],
  requirements: [
    'WordPress 6.0, WooCommerce 8.0 ve PHP 7.4 veya üstü. WooCommerce etkin olmalı.',
    'Site `https://` ile açılmalı. WordPress’te **Ayarlar → Genel** (Settings → General) sayfasındaki **WordPress Adresi** (WordPress Address) ile **Site Adresi** (Site Address) aynı olmalı.',
    'Kalıcı bağlantılar (**Ayarlar → Kalıcı bağlantılar**, Settings → Permalinks) **Düz** (Plain) seçeneğinde olmamalı.',
    'WordPress, `example.com/shop` gibi bir klasörde değil, alan adının veya alt alan adının kendisinde kurulu olmalı.',
    'WordPress yöneticisi olmalı ve bu tarayıcıda {{brand}} hesabınıza bu çalışma alanının sahibi veya yöneticisi olarak giriş yapmış olmalısınız.',
  ],
  steps: [
    {
      title: 'WordPress eklentisini indirin',
      body: ['Dosyayı açmayın. WordPress’e olduğu gibi, `zip` dosyası olarak yüklenir.'],
      slot: 'download',
    },
    {
      title: 'WordPress’te kurup etkinleştirin',
      body: [
        'WordPress yönetiminde eklentiler bölümünden yeni eklenti ekleyip dosya yükleme sayfasını açın (**Plugins → Add Plugin → Upload Plugin**; eski sürümlerde **Add New**).',
        'Dosyayı seçin, kurma düğmesine (**Install Now**), ardından etkinleştirme düğmesine (**Activate Plugin**) basın.',
      ],
    },
    {
      title: 'Eklentiye panelin adresini verin',
      body: [
        'WordPress’in yan menüsünde **{{label}}** sayfasını açın.',
        '`{{appUrl}}` adresini kopyalayıp **{{label}} URL** alanına yapıştırın.',
        '**Advanced settings** bölümünü olduğu gibi bırakın.',
      ],
      slot: 'address',
    },
    {
      title: 'Mağazayı bağlayın',
      body: [
        '**Connect to {{label}}** düğmesine basın. {{brand}} onay sayfası açılır.',
        'Bu çalışma alanını seçin ve asistanın neleri okuyabileceğini belirleyin. **Siparişler** ve **Kargo takibi** başlangıçta kapalıdır; asistan “Siparişim nerede?” sorusunu yanıtlasın istiyorsanız açın.',
        'On dakika içinde **Onayla ve bağlan** düğmesine basın.',
        'WordPress’e geri dönersiniz; orada **Store connected** yazar.',
      ],
    },
    {
      title: 'Sohbeti mağazada gösterin',
      body: [
        'Aynı WordPress sayfasında **Show the chat widget in the store** kutusunu işaretleyip **Save** düğmesine basın.',
        'Temanıza daha önce elle sohbet kodu eklediyseniz onu kaldırın. O kod durdukça asistan giriş yapmış müşteriyi tanımaz.',
      ],
    },
    {
      title: 'Ürünlerinizin okunmasını bekleyin',
      body: [
        'Bu sayfaya dönün. Ürünleriniz ilk kez okunur ve kaç ürün olduğunu burada görürsünüz.',
        'Büyük mağazalarda daha uzun sürer. Tamamlanana kadar asistan ürün ve sipariş sorularını yanıtlayamaz.',
      ],
    },
  ],
  check: [
    'Bu sayfada mağaza **Sağlıklı** görünür ve ürün sayısı yazar.',
    'Sitenizde sohbeti açıp bir ürünün fiyatını veya stoğunu sorun.',
    'Siparişlere izin verdiyseniz mağazaya bir müşteri olarak giriş yapıp “Siparişim nerede?” diye sorun.',
  ],
  turnOff: [
    'Yapay zekâ asistanı mağazayı okumayı hemen bırakır ve giriş yapmış müşterileri artık tanımaz.',
    'Bağlantı, ayarlar ve okunmuş ürünler kalır. Yeniden açtığınızda ürünler baştan okunur.',
    'Sohbet sitenizde görünmeye devam eder. Kaldırmak için WordPress’te sohbet aracının işaretini kaldırın.',
  ],
  remove: [
    'Mağazanın bağlantısı kesilir; bağlantı anahtarı ve buraya kopyalanan ürünler silinir. Mağazanızda hiçbir şey değişmez.',
    'Sohbetleriniz ve kişileriniz kalır.',
    'İşi WordPress’te de tamamlayın: **{{label}}** sayfasını açın, **Disconnect** düğmesine basın, sonra eklentiyi devre dışı bırakıp silin. O zamana kadar sohbet sitenizde kalır.',
  ],
  update: [
    'Kendiliğinden: WordPress’in eklentiler sayfasında bu eklenti için otomatik güncellemeyi açın (**Enable auto-updates**).',
    'Elle: yeni sürümü bu sayfadan indirin, ilk seferdeki gibi WordPress’e yükleyin ve mevcut olanı yüklenenle değiştirme düğmesine (**Replace current with uploaded**) basın. Bağlantı ve ayarlar kalır.',
  ],
  hideChat: [
    'WordPress’te **{{label}}** sayfasını açın, **Show the chat widget in the store** işaretini kaldırın ve **Save** düğmesine basın.',
    'Mağaza bağlı kalır; sohbeti istediğiniz zaman yeniden gösterebilirsiniz.',
  ],
  shopInChat: [
    'Ürün kartları: **Widget → Alışveriş** bölümünde açın. Asistan bir ürününüzün adını andığında resmi, fiyatı ve stok durumu yanıtın altında, sayfasının bağlantısıyla gösterilir. Fiyat için eklentinin 1.3.0 veya daha yeni bir sürümü gerekir; daha eskisinde kartta fiyat olmaz.',
    'Sepete ekleme: bunu da **Widget → Alışveriş** bölümünde açın. Sonra WordPress’te **{{label}}** sayfasını açın, **Let visitors add products to their cart from the chat** kutusunu işaretleyip **Save** düğmesine basın. Son olarak bu sayfada **Bağlantıyı kontrol et** düğmesine basın. Eklentinin 1.3.0 veya daha yeni bir sürümü gerekir.',
    'Ziyaretçi seçenekleri belirler ve onaylar; fiyat ve stok o anda mağazanıza sorulur. Ürün, ziyaretçinin kendi sepetine girer. Asistan kendiliğinden bir şey eklemez; sipariş ve ödeme her zamanki gibi mağazanızda yapılır.',
    'Seçeneklerinden fazlasını isteyen bir ürün, örneğin bir metin veya dosya, kendi sayfasında sipariş edilir. Kartı o sayfayı açar.',
    'İndirim kodları: kodu önce WooCommerce’te oluşturun, sonra aynısını **Widget → Alışveriş** bölümüne yazın. Biz onu denetlemeyiz ve sepete uygulamayız: ziyaretçi kopyalar.',
    'Bunların her biri yalnızca planınız içeriyorsa vardır.',
  ],
  limits: [
    'Bir çalışma alanına bir WooCommerce mağazası bağlanır. Başka bir mağaza bağlarsanız öncekinin yerini alır.',
    'Asistan yalnızca okur. Sipariş vermez, iptal etmez, para iadesi yapmaz ve kupon oluşturmaz.',
    'Sipariş bilgisi yalnızca mağazanıza giriş yapmış müşteriye söylenir. Üye olmadan alışveriş yapan biri sohbette sipariş durumunu öğrenemez.',
    'Sipariş yanıtları planınıza da bağlıdır. Planınız kapsamıyorsa bu sayfada yanında **Planınızda yok** yazar.',
    'Takip kodu, WooCommerce Shipment Tracking eklentisinden veya onunla uyumlu bir eklentiden okunur. Yalnızca sipariş notuna yazılmış bir kod okunmaz.',
    'Yayınlanmamış ürünler ve kupon kodları okunmaz.',
    'Fiyat, stok ve ürün değişiklikleri genellikle hemen gelir. Ayrıca değişiklikleri 15 dakikada bir okuruz.',
    'Birden çok siteli WordPress ağında eklentiyi her sitede ayrı ayrı etkinleştirin.',
  ],
  privacy: [
    'Asistan hızlı yanıt versin diye yayınlanmış ürünlerinizin bilgileri buraya kopyalanır. Bağlantıyı kesince silinir.',
    'Siparişler kopyalanmaz. Müşteri kendi siparişini sorduğunda bilgi o anda mağazadan okunur.',
    'Giriş yapmış müşterinin adı, e-postası ve telefonu sohbetle birlikte gelir; ekibiniz kiminle konuştuğunu bilir.',
    'WordPress şifreleri ve kart bilgileri hiçbir zaman okunmaz. Bağlantı anahtarı şifrelenir.',
  ],
  problems: [
    {
      title: 'WordPress bağlantı isteğinin reddedildiğini söylüyor (kod 400)',
      body: 'Üç şeye bakın: adres alanında tam olarak `{{appUrl}}` yazmalı, site `https://` ile açılmalı ve WordPress’te **WordPress Adresi** (WordPress Address) ile **Site Adresi** (Site Address) aynı olmalı. Sonra yeniden bağlanın.',
    },
    {
      title: 'WordPress bağlanamadığını söylüyor (Could not connect)',
      body: 'Sitenizin sunucusu bize ulaşamıyor. Barındırma şirketinizden `{{appUrl}}` adresine giden bağlantılara izin vermesini isteyin.',
    },
    {
      title: 'Onay sayfası açılmıyor veya süresi dolmuş',
      body: 'Önce bu tarayıcıda panele giriş yapın. Sonra WordPress’te bağlanma düğmesine yeniden basın ve on dakika içinde onaylayın.',
    },
    {
      title: 'WordPress bağlantı onayının reddedildiğini söylüyor (rejected the connection confirmation)',
      body: 'Bağlanma düğmesine bir kez daha basın. Yine reddedilirse bu mağaza başka bir çalışma alanına bağlıdır; bir mağaza yalnızca bir çalışma alanında çalışır. O çalışma alanında bu eklentinin sayfasındaki **Bağlantıyı kes** düğmesine basın, sonra WordPress’ten yeniden bağlayın.',
    },
    {
      title: 'Mağaza “Ulaşılamıyor” görünüyor',
      body: 'Sitenizi mobil veri kullanan bir telefonda açın; açılması gerekir. Sonra sitenizin adresinin sonuna `/wp-json/` ekleyip tarayıcıda açın; koda benzeyen metinle dolu bir sayfa görmelisiniz. Başka bir şey çıkıyorsa bir güvenlik eklentisi, Cloudflare veya bakım modu bizi engelliyordur; o adrese orada izin verin. Yurt dışından erişim de kapalı olmamalı. Son olarak bu sayfada **Bağlantıyı kontrol et** düğmesine basın.',
    },
    {
      title: 'Mağaza “Eklenti etkin değil” görünüyor, oysa eklenti etkin',
      body: 'WordPress eklentimizin adresini bulamıyor. WordPress’te **Ayarlar → Kalıcı bağlantılar** (Settings → Permalinks) sayfasını açın, **Düz** (Plain) dışında bir seçenek seçip **Değişiklikleri kaydet** (Save Changes) düğmesine basın. Zaten başka bir seçenek seçiliyse yalnızca kaydedin. Sonra bu sayfada **Bağlantıyı kontrol et** düğmesine basın. Düzelmezse bir güvenlik eklentisi veya barındırma şirketiniz `/wp-json/` adresini engelliyor olabilir; bu adres açık olmalı.',
    },
    {
      title: 'Mağazanın bağlantı anahtarı kabul edilmiyor',
      body: 'Genellikle yedekten dönünce veya site taşınınca olur ya da sunucunun saati 5 dakikadan fazla kaymıştır. Saati düzeltin, sonra WordPress’te **Disconnect** düğmesine basıp yeniden bağlanın.',
    },
    {
      title: 'Sohbet sitede görünmüyor',
      body: 'WordPress’te sohbet aracının işaretli ve kaydedilmiş olduğuna bakın. Panelde **Widget → Alan adları** bölümünde bir listeniz varsa mağazanın alan adı da orada olmalı. Son olarak sitenin önbelleğini temizleyin.',
    },
    {
      title: 'Asistan, giriş yapmış müşteriden yeniden giriş yapmasını istiyor',
      body: 'Ya daha önce elle eklediğiniz sohbet kodu hâlâ temadadır ya da sitenin önbelleği ona ziyaretçi sayfasını gösteriyordur. Kodu kaldırın ve hesap sayfalarını önbelleğin dışında tutun.',
    },
    {
      title: 'Asistan sipariş sorularını yanıtlamıyor',
      body: 'Üç şeye bakın: bu sayfada **Siparişler** açık olmalı, yanında **Planınızda yok** yazmamalı ve müşteri mağazanıza giriş yapmış olmalı. Takip kodu için **Kargo takibi** de açık olmalı.',
    },
    {
      title: 'Asistan yeni bir ürünü bilmiyor',
      body: 'Ürünün yayında olduğuna bakın. Sonra bu sayfada **Şimdi eşitle** düğmesine basın ve bitmesini bekleyin.',
    },
  ],
  faq: [
    {
      title: 'Sohbet kodunu siteme ayrıca eklemem gerekir mi?',
      body: 'Hayır. Eklenti sohbeti kendisi gösterir. Yanında elle eklenmiş bir kod bırakmayın.',
    },
    {
      title: 'Biri başkasının siparişini görebilir mi?',
      body: 'Hayır. Yalnızca mağazanıza giriş yapmış müşteriye kendi siparişi söylenir. Sohbete sipariş numarası, e-posta veya telefon yazmak yetmez.',
    },
    {
      title: 'Birden fazla WooCommerce mağazası bağlayabilir miyim?',
      body: 'Her çalışma alanında bir tane. Diğer mağazayı başka bir çalışma alanına bağlayın.',
    },
    {
      title: 'Eklentiyi WordPress’te devre dışı bırakır veya silersem ne olur?',
      body: 'Sohbet sitenizden kalkar ama mağaza burada bağlı kalır ve bir süre sonra “Eklenti etkin değil” görünür. Önce bağlantıyı kesin, sonra eklentiyi silin.',
    },
    {
      title: 'Eklenti ödeme sayfamı yavaşlatır mı?',
      body: 'Hayır. Alışveriş ve ödeme sırasında mağazanızın sunucusu bizi beklemez. Ürün değişiklikleri arka planda gönderilir, sohbet aracı da sayfadan ayrı yüklenir.',
    },
  ],
};

export default guide;
