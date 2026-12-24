import type { PluginGuide } from '../types';

const guide: PluginGuide = {
  benefits: [
    {
      title: 'Müşterilerin her gün sorduklarına yanıt',
      body: 'Hizmetin ödeme tarihi, alan adının bitişi, fatura veya talep durumu: müşteri sohbette sorar, yanıtını hemen alır.',
    },
    {
      title: 'WHMCS’inizden canlı',
      body: 'Her yanıt o anda WHMCS’inizden okunur. Hesaplar ve faturalar bize kopyalanmaz.',
    },
    {
      title: 'Her müşteri yalnızca kendi hesabını görür',
      body: 'Hesap bilgileri yalnızca müşteri alanında oturum açmış ve orada bunları görme izni olan kişiye söylenir.',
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
        'Dosyayı WHMCS’in ana klasöründe, `configuration.php` dosyasının bulunduğu yerde arşivden çıkarın.',
        '`{{folder}}` klasörü eklenir. `INSTALL.txt` dosyasını silebilirsiniz.',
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
        '**Addons → {{addon}}** sayfasını açın ve **Connect to {{addon}}** düğmesine basın. Yazılacak bir adres yoktur.',
        '{{brand}} onay sayfasında bu çalışma alanını seçin ve **Onayla ve bağlan** düğmesine basın. Bunun için on dakikanız var.',
        'WHMCS’e geri dönersiniz; orada **Connected** yazar.',
      ],
    },
    {
      title: 'Sohbeti müşteri alanında görün',
      body: [
        'WHMCS’in müşteri sayfasını açın. Sohbet düğmesi sayfanın köşesindedir.',
        'Şablona daha önce elle sohbet kodu eklediyseniz onu kaldırın. O kod durdukça asistan oturum açmış müşteriyi tanımaz.',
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
    'Müşteri alanında sohbeti açıp hizmetlerinizden birinin fiyatını sorun.',
    'Müşteri alanında bir deneme müşterisiyle oturum açıp “Hizmetim ne zaman yenilenecek?” diye sorun. Yöneticinin Login as Client seçeneğiyle müşteri tanınmaz.',
  ],
  turnOff: [
    'Yapay zekâ asistanı WHMCS’inizi okumayı hemen bırakır ve oturum açmış müşterileri tanımaz.',
    'Bağlantı ve ayarlar kalır. İstediğiniz zaman yeniden açabilirsiniz.',
    'Sohbet müşteri alanında görünmeye devam eder. Kaldırmak için WHMCS’teki eklenti sayfasında sohbet aracının işaretini kaldırın.',
  ],
  remove: [
    'WHMCS’inizin bağlantısı kesilir ve bağlantı anahtarı burada silinir. WHMCS’teki bilgiler değişmez.',
    'Konuşmalarınız ve kişileriniz kalır.',
    'İşi WHMCS’te de tamamlayın: **System Settings → Addon Modules** sayfasında **{{addon}}** yanındaki **Deactivate** düğmesine basın, sonra `{{folder}}` klasörünü silin. O zamana kadar sohbet müşteri alanında kalır.',
  ],
  update: [
    'Kendiliğinden: WHMCS’teki eklenti sayfasında **Install addon updates automatically** işaretli olduğu sürece WHMCS’in cron görevi her saat yeni sürüme bakar ve kurar.',
    'Elle: yeni sürümü indirin, WHMCS’in ana klasöründe eski dosyaların üzerine açın ve **Check connection** düğmesine basın.',
    'Güncellemek için **Deactivate** düğmesine basmayın; bu, bağlantıyı ve eklentinin ayarlarını siler.',
  ],
  hideChat: [
    'WHMCS’te **Addons → {{addon}}** sayfasını açın, **Add the {{addon}} widget to the client area automatically** işaretini kaldırın ve **Save** düğmesine basın.',
    'Bağlantı kalır; sohbeti istediğiniz zaman yeniden gösterebilirsiniz.',
  ],
  limits: [
    'Bir çalışma alanına bir WHMCS bağlanır. Başka bir WHMCS bağlarsanız öncekinin yerini alır.',
    'Asistan yalnızca okur. Fatura ödemez, hizmet yenilemez veya iptal etmez, şifre ya da DNS değiştirmez ve talep açmaz.',
    'Bir bölümün iki yerde açık olması gerekir: bu sayfada ve WHMCS’teki eklenti sayfasında. WHMCS’te hepsi baştan açıktır.',
    'Bir talebin tamamı değil, durumu ve son yanıtlarının kısa bir bölümü okunur.',
    'Siparişler, hizmetler, alan adları, faturalar ve talepler planınıza da bağlıdır. Planınızın kapsamadığı bölümün yanında bu sayfada **Planınızda yok** yazar.',
    'WHMCS’teki eklenti sayfası İngilizce veya Farsçadır.',
  ],
  privacy: [
    'Hizmetler, alan adları, faturalar, siparişler ve talepler kopyalanmaz. Biri sorduğunda o anda WHMCS’ten okunur.',
    'Oturum açmış müşterinin adı ve e-postası sohbetle birlikte gelir; ekibiniz kiminle konuştuğunu bilir. Bunu WHMCS’teki eklenti sayfasından kapatabilirsiniz.',
    'Şifreler ve kart bilgileri hiçbir zaman okunmaz. Bağlantı anahtarı şifrelenir.',
    'WHMCS’teki eklenti sayfasında **Sign out all customers from the assistant** düğmesi, tanınan bütün müşterilerin erişimini o anda bitirir.',
  ],
  problems: [
    {
      title: 'WHMCS, sayfayı System URL adresinden açmanızı söylüyor',
      body: 'Yönetim sayfasını **System URL** dışında bir adresle açtınız; örneğin `www` ile veya `www` olmadan. O adresten giriş yapın ve bağlanma düğmesine yeniden basın.',
    },
    {
      title: 'Bağlanırken işlemin tamamlanamadığını söylüyor',
      body: 'Genellikle **System URL** `https://` ile başlamıyordur. **System Settings → General Settings** sayfasında düzeltip yeniden bağlanın.',
    },
    {
      title: 'WHMCS’iniz “Ulaşılamıyor” görünüyor',
      body: 'Müşteri alanının dışarıdan açıldığını kontrol edin. Sonra WHMCS adresinizin sonuna `{{folder}}api.php` ekleyip tarayıcıda açın; bir web sayfası değil, kısa bir metin görmelisiniz. Başka bir sayfa çıkıyorsa bir güvenlik duvarı veya bakım modu bizi engelliyordur.',
    },
    {
      title: 'Bağlantı anahtarı kabul edilmiyor',
      body: 'Genellikle yedekten dönünce olur ya da sunucunun saati 5 dakikadan fazla kaymıştır. Saati düzeltin, sonra eklenti sayfasında **Disconnect** düğmesine basıp yeniden bağlanın.',
    },
    {
      title: 'Asistan bir fatura veya hizmet hakkında yanıt vermiyor',
      body: 'Üç şeye bakın: o bölüm burada açık olmalı, **Addons → {{addon}}** sayfasında da açık olmalı ve müşteri, müşteri alanında oturum açmış olmalı.',
    },
    {
      title: 'Asistan, oturum açmış müşteriden giriş yapmasını istiyor',
      body: 'Genellikle daha önce elle eklediğiniz sohbet kodu hâlâ şablondadır. Onu kaldırın; eklentinin kendi sohbet aracı gösterilsin.',
    },
    {
      title: 'Sohbet müşteri alanında görünmüyor',
      body: 'Eklenti sayfasında WHMCS’in bağlı ve sohbet kutusunun işaretli olduğuna bakın. Panelde **Widget → Alan adları** bölümünde bir listeniz varsa WHMCS’in alan adı da orada olmalı.',
    },
    {
      title: 'Yeni sürüm kendiliğinden kurulmuyor',
      body: 'Otomatik güncelleme için WHMCS’in cron görevi, PHP’nin sodium ve zip eklentileri ve `modules/addons` klasörüne yazma izni gerekir. Kesin neden eklenti sayfasında, **Update status** yanında yazar. O zamana kadar elle güncelleyin.',
    },
  ],
  faq: [
    {
      title: 'Oturum açmamış biri neleri sorabilir?',
      body: 'Sitenizde herkese açık olanları: ürünler ve fiyatlar; açtıysanız duyurular, bilgi bankası yazıları ve ağ durumu.',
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
      body: 'Hayır, yalnızca taleplerin durumunu söyler. Müşterinin yardıma ihtiyacı olduğunda sohbet ekibinize aktarılır.',
    },
    {
      title: 'Eklentiyi devre dışı bırakınca WHMCS verilerim silinir mi?',
      body: 'Hayır. Yalnızca eklentinin kendi tabloları ve ayarları silinir. Müşterilere, faturalara ve hizmetlere dokunulmaz.',
    },
  ],
};

export default guide;
