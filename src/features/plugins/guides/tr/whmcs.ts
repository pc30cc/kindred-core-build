import type { PluginGuide } from '../types';

const guide: PluginGuide = {
  benefits: [
    {
      title: 'Müşterilerin her gün sorduklarına yanıt',
      body: 'Hizmetin ödeme tarihi, alan adının bitişi, fatura veya talep durumu: müşteri sohbette sorar, yanıtını hemen alır.',
    },
    {
      title: 'WHMCS’inizden canlı',
      body: 'Yanıtlar doğrudan WHMCS’inizden okunur. Hesapların ve faturaların kopyası bizde tutulmaz.',
    },
    {
      title: 'Her müşteri yalnızca kendi hesabını görür',
      body: 'Hesap bilgileri yalnızca müşteri alanına giriş yapmış ve orada bunları görme izni olan kişiye söylenir.',
    },
    {
      title: 'Müşteri alanında sohbet',
      body: 'Bağlandıktan sonra sohbet aracı müşteri alanında kendiliğinden görünür. Kod yazmanız gerekmez.',
    },
  ],
  requirements: [
    'WHMCS 8.0 ve PHP 7.2 veya üstü.',
    '**System URL** (**System Settings → General Settings** içinde) `https://` ile başlamalı ve WHMCS yönetimini aynı adresten açmış olmalısınız.',
    'WHMCS sunucusuna dosya yükleyebilmeli ve WHMCS yöneticisi olmalısınız.',
    'Bu tarayıcıda {{brand}} hesabınıza bu çalışma alanının sahibi veya yöneticisi olarak giriş yapmış olmalısınız.',
  ],
  steps: [
    {
      title: 'Eklentiyi indirip sunucuya koyun',
      body: [
        'Dosyayı indirin, sunucunuzda WHMCS’in ana klasörüne (`configuration.php` dosyasının bulunduğu yere), örneğin barındırma panelinizin dosya yöneticisiyle yükleyin ve orada arşivden çıkarın.',
        '`{{folder}}` klasörü eklenir. Ardından zip dosyasını ve `INSTALL.txt` dosyasını silebilirsiniz.',
      ],
      slot: 'download',
    },
    {
      title: 'WHMCS’te etkinleştirin',
      body: [
        '**System Settings → Addon Modules** sayfasına gidin ve **{{addon}}** satırında **Activate** düğmesine basın.',
        'Aynı satırda **Configure** düğmesine basın, **Access Control** altında yönetici rolünüzü işaretleyin ve **Save Changes** düğmesine basın.',
      ],
    },
    {
      title: 'WHMCS’inizi bağlayın',
      body: [
        '**Addons → {{addon}}** sayfasını açın ve **Connect to {{addon}}** düğmesine basın. Adres yazmanız gerekmez.',
        '{{brand}} onay sayfasında bu çalışma alanını seçin ve **Onayla ve bağlan** düğmesine basın. Bunun için on dakikanız var.',
        'WHMCS’e geri dönersiniz; orada **Connected** yazar.',
      ],
    },
    {
      title: 'Sohbetin müşteri alanında göründüğüne bakın',
      body: [
        'WHMCS müşteri alanını, yani müşterilerinizin gördüğü sayfayı açın. Sohbet düğmesi sayfanın köşesindedir.',
        'Şablona daha önce elle sohbet kodu eklediyseniz onu kaldırın. O kod durdukça asistan giriş yapmış müşteriyi tanımaz.',
      ],
    },
    {
      title: 'Asistanın neleri okuyacağını seçin',
      body: [
        'Bu sayfaya dönün. Başlangıçta yalnızca **Ürünler ve fiyatlar** açıktır.',
        'Hizmetler, alan adları, faturalar, siparişler, talepler ve diğerlerinden istediklerinizi açın.',
      ],
    },
  ],
  check: [
    'Bu sayfada WHMCS’iniz **Sağlıklı** görünür. **Bağlantıyı kontrol et** düğmesi bunu o anda dener.',
    'Müşteri alanında sohbeti açıp hizmetlerinizden birinin fiyatını sorun; örneğin “Linux hosting fiyatı nedir?”',
    'Müşteri alanına bir deneme müşterisiyle giriş yapıp “Hizmetim ne zaman yenilenecek?” diye sorun. Yönetim alanındaki **Login as Owner** ile girerseniz müşteri tanınmaz.',
  ],
  turnOff: [
    'Yapay zekâ asistanı WHMCS’inizi okumayı hemen bırakır ve giriş yapmış müşterileri artık tanımaz.',
    'Bağlantı ve seçtiğiniz bölümler kalır. Yeniden açtığınızda tekrar bağlamanız gerekmez.',
    'Sohbet müşteri alanında görünmeye devam eder. Kaldırmak için WHMCS’teki eklenti sayfasında sohbet aracının işaretini kaldırın.',
  ],
  remove: [
    'WHMCS’inizin bağlantısı kesilir ve bağlantı anahtarı burada silinir. WHMCS’teki bilgiler değişmez.',
    'Sohbetleriniz ve kişileriniz kalır.',
    'İşi WHMCS’te de tamamlayın: **System Settings → Addon Modules** sayfasında **{{addon}}** yanındaki **Deactivate** düğmesine basın, sonra `{{folder}}` klasörünü silin. O zamana kadar sohbet müşteri alanında kalır.',
  ],
  update: [
    'Kendiliğinden: WHMCS’teki eklenti sayfasında **Install addon updates automatically** işaretli olduğu sürece WHMCS’in cron görevi (zamanlanmış görevler) her saat yeni sürüm olup olmadığına bakar, varsa kurar.',
    'Elle: yeni sürümü bu sayfadan indirin, WHMCS’in ana klasörüne yükleyin ve orada eski dosyaların üzerine çıkarın. Sonra WHMCS’teki eklenti sayfasında **Check connection** düğmesine basın.',
    'Güncellemek için **Deactivate** düğmesine basmayın; bu, bağlantıyı ve eklentinin ayarlarını siler.',
  ],
  hideChat: [
    'WHMCS’te **Addons → {{addon}}** sayfasını açın, **Add the {{addon}} widget to the client area automatically** işaretini kaldırın ve **Save** düğmesine basın.',
    'Bağlantı kalır; sohbeti istediğiniz zaman yeniden gösterebilirsiniz.',
  ],
  limits: [
    'Bir çalışma alanına bir WHMCS bağlanır. Başka bir WHMCS bağlarsanız öncekinin yerini alır.',
    'Asistan yalnızca okur. Fatura ödemez, hizmet yenilemez, iptal etmez, şifre ya da DNS değiştirmez ve talep açmaz.',
    'Bir bölümün iki yerde açık olması gerekir: bu sayfada ve WHMCS’teki eklenti sayfasında. WHMCS’te hepsi baştan açıktır. Bir bölümü sonradan WHMCS’te açarsanız ardından bu sayfada **Bağlantıyı kontrol et** düğmesine basın.',
    'Bir talebin yalnızca durumu ve son yanıtlarının kısa bir bölümü okunur.',
    'WHMCS’te bir ürünü veya fiyatı değiştirdikten sonra 5 dakikaya kadar (bilgi bankası makalelerinde 10 dakikaya kadar) eski yanıt verilebilir.',
    'Siparişler, hizmetler, alan adları, faturalar ve talepler planınıza da bağlıdır. Planınızın kapsamadığı bölümün yanında bu sayfada **Planınızda yok** yazar.',
    'WHMCS’teki eklenti sayfası İngilizce veya Farsçadır.',
  ],
  privacy: [
    'Hizmetler, alan adları, faturalar, siparişler ve talepler kopyalanmaz. Müşteri sorduğunda WHMCS’ten okunur.',
    'Giriş yapmış müşterinin adı ve e-postası sohbetle birlikte gelir; ekibiniz kiminle konuştuğunu bilir. Bunu WHMCS’teki eklenti sayfasından kapatabilirsiniz.',
    'Şifreler ve kart bilgileri hiçbir zaman okunmaz. Bağlantı anahtarı şifrelenir.',
    'WHMCS’teki eklenti sayfasında **Sign out all customers from the assistant** düğmesi, tanınan bütün müşterilerin erişimini o anda bitirir.',
  ],
  problems: [
    {
      title: 'WHMCS, sayfayı System URL adresinden açmanızı söylüyor',
      body: 'Yönetim sayfasını **System URL** dışında bir adresle açtınız; örneğin `www` ile veya `www` olmadan. **System URL** adresinin kendisinden yönetim alanına giriş yapın ve bağlanma düğmesine yeniden basın.',
    },
    {
      title: 'Bağlanırken işlemin tamamlanamadığı yazıyor',
      body: 'Genellikle **System URL** `https://` ile başlamıyordur. **System Settings → General Settings** sayfasında düzeltip yeniden bağlanın.',
    },
    {
      title: 'Onaydan sonra WHMCS bağlantının tamamlanamadığını söylüyor',
      body: 'Bağlanma düğmesine bir kez daha basın. Aynısını söylerse bu WHMCS başka bir çalışma alanına bağlıdır; bir WHMCS yalnızca bir çalışma alanında çalışır. O çalışma alanında bu eklentinin sayfasındaki **Bağlantıyı kes** düğmesine basın, sonra yeniden bağlayın.',
    },
    {
      title: 'WHMCS’iniz “Ulaşılamıyor” görünüyor',
      body: 'Müşteri alanını mobil veri kullanan bir telefonda açın; açılması gerekir. Sonra WHMCS adresinizin sonuna `{{folder}}api.php` ekleyip tarayıcıda açın; içinde `method_not_allowed` yazan kısa bir satır görürseniz o adresi hiçbir şey engellemiyordur. Başka bir sayfa çıkıyorsa bir güvenlik duvarı veya bakım modu bizi engelliyordur. Yurt dışından erişim de kapalı olmamalı. Son olarak bu sayfada **Bağlantıyı kontrol et** düğmesine basın.',
    },
    {
      title: 'Bağlantı anahtarı kabul edilmiyor',
      body: 'Genellikle yedekten dönünce olur ya da sunucunun saati 5 dakikadan fazla kaymıştır. Saati düzeltin, sonra eklenti sayfasında **Disconnect** düğmesine basıp yeniden bağlanın.',
    },
    {
      title: 'Asistan bir fatura veya hizmet hakkında yanıt vermiyor',
      body: 'Üç şeye bakın: o bölüm burada açık olmalı, **Addons → {{addon}}** sayfasında da açık olmalı ve müşteri, müşteri alanına giriş yapmış olmalı. WHMCS’te yeni açtıysanız burada **Bağlantıyı kontrol et** düğmesine basın.',
    },
    {
      title: 'Asistan, giriş yapmış müşteriden yeniden giriş yapmasını istiyor',
      body: 'Genellikle daha önce elle eklediğiniz sohbet kodu hâlâ şablondadır. Onu kaldırın; eklentinin kendi sohbet aracı gösterilsin.',
    },
    {
      title: 'Sohbet müşteri alanında görünmüyor',
      body: 'Eklenti sayfasında WHMCS’in bağlı ve sohbet aracının işaretli olduğuna bakın. Panelde **Widget → Alan adları** bölümünde bir listeniz varsa WHMCS’in alan adı da orada olmalı.',
    },
    {
      title: 'Yeni sürüm kendiliğinden kurulmuyor',
      body: 'Otomatik güncelleme üç şey ister: WHMCS’in cron görevi (zamanlanmış görevler) çalışmalı, PHP’nin sodium ve zip modülleri açık olmalı ve `modules/addons` klasörüne yazılabilmeli. Kesin neden eklenti sayfasında, **Update status** yanında yazar. O zamana kadar elle güncelleyin.',
    },
  ],
  faq: [
    {
      title: 'Giriş yapmamış biri neleri sorabilir?',
      body: 'Sitenizde herkese açık olanları: ürünler ve fiyatlar; açtıysanız duyurular, bilgi bankası makaleleri ve ağ durumu.',
    },
    {
      title: 'Bir müşterinin çalışanı onun bütün faturalarını görür mü?',
      body: 'Yalnızca WHMCS’te o kullanıcıya izin verildiyse. Asistan, kullanıcının WHMCS’teki izinlerine uyar.',
    },
    {
      title: 'Birden fazla WHMCS bağlayabilir miyim?',
      body: 'Her çalışma alanında bir tane. Diğerini başka bir çalışma alanına bağlayın.',
    },
    {
      title: 'Asistan müşteri için talep açabilir mi?',
      body: 'Hayır, yalnızca taleplerin durumunu söyler. Müşterinin yardıma ihtiyacı olduğunda sohbet ekibinize devredilir.',
    },
    {
      title: 'Eklentiyi devre dışı bırakınca WHMCS verilerim silinir mi?',
      body: 'Hayır. Yalnızca eklentinin kendi tabloları ve ayarları silinir. Müşterilere, faturalara ve hizmetlere dokunulmaz.',
    },
  ],
};

export default guide;
