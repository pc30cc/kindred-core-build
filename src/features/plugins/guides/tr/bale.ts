import type { PluginGuide } from '../types';

const guide: PluginGuide = {
  benefits: [
    {
      title: 'Bale mesajları diğer sohbetlerin yanında',
      body: 'Müşterilerin Bale’de botunuza yazdığı her mesaj Gelen Kutusu’na düşer, ekip oradan yanıtlar. Kimsenin elinde telefonla beklemesi gerekmez.',
    },
    {
      title: 'Kendi adınızla',
      body: 'Müşteriler bir çalışanın kişisel hesabıyla değil, işletmenizin botuyla konuşur.',
    },
    {
      title: 'Soru ve yardım yazıları menüsü',
      body: 'Bilgi Bankanızdaki sorular ve yazılar botun içinde okunur, ekipten kimse çevrimiçi değilken bile.',
    },
    {
      title: 'Yapay zekâ asistanının desteği',
      body: 'Planınızda yapay zekâ asistanı varsa önce onun yanıtlamasını, gerektiğinde sohbeti ekibe devretmesini seçebilirsiniz.',
    },
  ],
  requirements: [
    'Bale uygulamasında bir hesap. Botu bu hesapla oluşturursunuz. Bale’de botlara «بازو» denir.',
    'Başka bir hizmete bağlı olmayan bir bot. Botunuz yoksa bu adımlarda oluşturursunuz.',
    'Bu çalışma alanında sahip veya yönetici rolü.',
  ],
  steps: [
    {
      title: 'Bale’nin BotFather’ını açın',
      body: [
        '[«بازوی پدر»](https://ble.ir/botfather) sayfasına gidin. Bot oluşturmak için Bale’nin kendi botudur.',
        'Adının yanında mavi tik olmalı. Tik yoksa resmî bot değildir, onunla devam etmeyin.',
        '**شروع** (Başlat) düğmesine basın.',
      ],
    },
    {
      title: 'Botu oluşturun ve adını gönderin',
      body: [
        '**ساخت بازوی جدید** (yeni bot oluştur) düğmesine basın. Zaten bir botunuz varsa 4. adıma geçin.',
        'Müşterilerin sohbetin üstünde göreceği adı gönderin, örneğin mağazanızın adını.',
      ],
    },
    {
      title: 'Bota bir kullanıcı adı verin',
      body: [
        'İngilizce harflerle en az beş karakter yazın; ad `bot` ile bitmeli, örneğin `myshop_bot`',
        'Bu ad alınmışsa başka bir ad gönderin.',
        'Botun bağlantısı bu addan oluşur; kısa ve kalıcı bir ad seçin.',
      ],
    },
    {
      title: 'Botun belirtecini kopyalayın',
      body: [
        'Bale’nin BotFather’ı size bir belirteç (token) gönderir: birkaç rakam, iki nokta ve uzun bir dizi. Şuna benzer: `123456789:AbC…`',
        'Botunuz zaten var mı? Belirtecini yine Bale’nin BotFather’ından alın.',
        'Belirtecin tamamını, iki noktadan önceki rakamlarla birlikte kopyalayın.',
        'Bale’nin ödeme belirteci başka bir şeydir ve burada çalışmaz. Botun kendi belirteci gerekir.',
        'Belirteç, botun parolası gibidir. Kimseye vermeyin, destek ekibine bile.',
      ],
    },
    {
      title: 'Belirteci buraya girin',
      body: [
        'Belirteci bu sayfaya girin ve **Bağla** düğmesine basın.',
        'Genellikle birkaç saniye, bazen bir dakika kadar sürer. Botun adını gördüğünüzde bağlanmış demektir.',
      ],
      slot: 'connect',
    },
    {
      title: 'Bir deneme mesajı gönderin',
      body: [
        'Başka bir Bale hesabıyla kendi botunuzun bağlantısını açın, örneğin `https://ble.ir/myshop_bot`',
        '**شروع** (Başlat) düğmesine basın ve bir mesaj yazın.',
        'Mesaj **Gelen Kutusu** içinde görünmeli. Oradan yanıtlayın ve yanıtın Bale’ye ulaştığını kontrol edin.',
      ],
    },
    {
      title: 'Botun bağlantısını müşterilerinize verin',
      body: [
        'Bağlantıyı web sitenize, e-posta imzanıza, faturalarınıza ve kartvizitinize ekleyin.',
        'Botun adı ve açıklaması bu panelden değiştirilemez; bunları Bale’nin içinde ayarlarsınız.',
      ],
    },
  ],
  check: [
    'Bu sayfanın üstünde **Etkin** durumunu ve botunuzun adını görürsünüz.',
    'Deneme mesajı birkaç saniye içinde Gelen Kutusu’na geldi.',
    'Gelen Kutusu’ndan yazdığınız yanıt aynı Bale sohbetine ulaştı.',
  ],
  turnOff: [
    'Bot Bale’de kalır, ancak mesajları buraya gelmez ve kimse yanıt almaz; ne ekipten ne de yapay zekâ asistanından.',
    'Bu sürede bota yazılan mesajlar saklanmaz ve yeniden açtığınızda da gelmez.',
    'Önceki sohbetler ve ayarlar kalır. Açtığınızda bot, yeniden bağlamadan çalışır.',
  ],
  remove: [
    'Botun bu çalışma alanıyla bağlantısı kesilir ve belirteci sunucularımızdan silinir.',
    'Önceki sohbetler ve mesajlar Gelen Kutusu’nda kalır. Botun ayarları ve metinleri de saklanır; ileride yeniden bağlarsanız baştan yazmanız gerekmez.',
    'Botun kendisi Bale’den silinmez, bağlantısı da kalır.',
  ],
  limits: [
    'Önce müşterinin bota yazması gerekir. Buradan sohbet başlatamazsınız.',
    'Müşteriden 20 MB’a kadar fotoğraf, ses, MP4 video, PDF ve metin dosyası gelir; bu sınırı botlar için Bale koyar. Word, Excel ve zip dosyaları gelmez; sohbette yalnızca müşterinin bir dosya gönderdiği yazar.',
    'Gelen Kutusu’ndan 10 MB’a kadar görsel, 25 MB’a kadar PDF ve metin dosyası gönderebilirsiniz.',
    'Çıkartma sabit bir görsel, konum haritayı açan bir bağlantı, kişi kartı ise metin olarak gelir.',
    'Bot, her müşteriyle özel sohbet içindir. Gruplara eklemeyin.',
    'Bir çalışma alanına bir Bale botu bağlanır ve bir bot yalnızca bir çalışma alanında çalışır.',
  ],
  privacy: [
    'Yazan herkesin adı, kullanıcı adı ve profil fotoğrafı, mesajları ve dosyalarıyla birlikte bu çalışma alanında saklanır.',
    'Botun belirteci şifrelenir ve bir daha kimseye gösterilmez, size bile.',
    'Belirteci eline geçiren kişi botunuz adına mesaj yazabilir. Sızdığını düşünüyorsanız Bale’nin BotFather’ından yenisini alın ve **Bağlantı** bölümünde değiştirin.',
  ],
  problems: [
    {
      title: 'Belirteç kabul edilmiyor',
      body: 'Bir kısmı eksiktir, değiştirilmiştir ya da bot belirteci yerine ödeme belirtecini girmişsinizdir. Botun belirtecini Bale’nin BotFather’ından yeniden alın ve tamamını kopyalayın.',
    },
    {
      title: 'Botun başka bir çalışma alanında bağlı olduğu yazıyor',
      body: 'Bir bot yalnızca bir çalışma alanına bağlanabilir. Diğer çalışma alanında bağlantısını kesin ya da burası için başka bir bot oluşturun.',
    },
    {
      title: 'Müşterilerin mesajları Gelen Kutusu’na gelmiyor',
      body: 'Önce eklentinin açık olduğuna bakın. Ardından **Bağlantı** bölümünde bağlantıyı kontrol edin, sorun varsa onarın. Aynı botu başka bir hizmete veya programa da verdiyseniz oradan kaldırın; bir bot aynı anda tek bir hizmetle çalışır.',
    },
    {
      title: 'Yanıtınız bir müşteriye ulaşmıyor',
      body: 'Diğer müşteriler yanıt alıyorsa bu müşteri botu engellemiştir. Engeli kendisi kaldırana kadar ona mesaj gitmez.',
    },
    {
      title: 'Bot çalışıyordu, birden durdu',
      body: 'Belirteç Bale’nin BotFather’ında değiştirilmiş veya iptal edilmiştir. Yeni belirteci alın ve **Bağlantı** bölümünde değiştirin. Sohbetleriniz ve ayarlarınız olduğu gibi kalır.',
    },
    {
      title: 'Müşterinin dosyasının alınamadığı yazıyor',
      body: 'Dosya 20 MB’tan büyüktür, türü kabul edilmiyordur ya da planınızın depolama alanı doludur; nedeni mesajın içinde yazar. Müşteriden dosyayı görsel veya daha küçük bir PDF olarak göndermesini isteyin.',
    },
  ],
  faq: [
    {
      title: 'Telegram botundan farkı nedir?',
      body: 'Aynı şeyin Bale’deki hâlidir. Telegram botunuz Bale’de çalışmaz; orada ayrı bir bot oluşturursunuz. İkisinin mesajları da aynı Gelen Kutusu’na gelir.',
    },
    {
      title: 'Botun belirtecini kaybettim. Ne yapmalıyım?',
      body: 'Bale’nin BotFather’ında eski belirteci iptal edin ve yenisini alın. Sonra bu sayfanın **Bağlantı** bölümünde değiştirin.',
    },
    {
      title: 'Zaten kullandığım bir botu bağlayabilir miyim?',
      body: 'Evet. Yalnızca şunu bilin: Buraya bağlandıktan sonra mesajları bu Gelen Kutusu’na gelir, önceki hizmete artık ulaşmaz.',
    },
    {
      title: 'Henüz yazmamış müşterilere mesaj gönderebilir miyim?',
      body: 'Hayır. Sohbeti müşterinin başlatması gerekir. Botun bağlantısını görecekleri bir yere koyun.',
    },
    {
      title: 'Yapay zekâ asistanı Bale’de de yanıt verir mi?',
      body: 'Planınızda varsa ve açıksa evet. **Mesajlar** bölümünde önce yapay zekâ asistanının mı yoksa yalnızca ekibin mi yanıtlayacağını seçersiniz.',
    },
    {
      title: 'Müşteriler menüyü nasıl açar?',
      body: '**شروع** (Başlat) düğmesine basarak veya `/menu` yazarak. Önce yapay zekâ asistanı yanıtlıyorsa müşteriyi kendisi karşılar; menü `/new` yazınca açılır.',
    },
    {
      title: 'Kapatmak, bağlantıyı kesmek ve kaldırmak arasındaki fark nedir?',
      body: 'Kapatmak geçicidir: bağlantı kalır, yalnızca hiçbir şey alınmaz ve gönderilmez. Bağlantıyı kesmek belirteci siler; böylece başka bir bot bağlayabilirsiniz. Kaldırmak aynısını yapar ve eklentiyi de bu çalışma alanından çıkarır. Üçünde de sohbetleriniz ve ayarlarınız kalır.',
    },
  ],
};

export default guide;
