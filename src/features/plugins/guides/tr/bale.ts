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
      title: 'Soru ve yardım makaleleri menüsü',
      body: 'Bilgi Bankanızdaki sorular ve makaleler botun içinde okunur, ekipten kimse çevrimiçi değilken bile.',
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
        '[«بازوی پدر»](https://ble.ir/botfather) sayfasına gidin. Bale’nin bot oluşturmaya yarayan resmî botudur.',
        'Kullanıcı adı tam olarak `@botfather` olmalı. Başka bir şeyse resmî bot değildir, onunla devam etmeyin.',
        '**شروع** (Başlat) düğmesine basın.',
      ],
    },
    {
      title: 'Botu oluşturun ve adını gönderin',
      body: [
        'Zaten bir botunuz varsa 4. adıma geçin. Yoksa **ساخت بازوی جدید** (yeni bot oluştur) düğmesine basın.',
        'Müşterilerin sohbetin üstünde göreceği adı gönderin, örneğin mağazanızın adını.',
      ],
    },
    {
      title: 'Bota bir kullanıcı adı verin',
      body: [
        'İngilizce harflerle en az beş karakter yazın; ad `bot` ile bitmeli, örneğin `myshop_bot`',
        'Bu ad alınmışsa başka bir ad gönderin.',
        'Botun adresi bu addan oluşur; kısa ve kalıcı bir ad seçin.',
      ],
    },
    {
      title: 'Botun belirtecini kopyalayın',
      body: [
        'Bale’nin BotFather’ı size bir belirteç (token) gönderir: birkaç rakam, iki nokta ve uzun bir dizi. Şuna benzer: `123456789:AbC…`',
        'Botunuz zaten var mı? Botun belirteci, onu oluşturduğunuzda Bale’nin BotFather’ının gönderdiği mesajdadır. Bulamazsanız Bale’nin BotFather’ına `/help` gönderin; gösterdiği komutlarla eski belirteci iptal edip yenisini alın.',
        'Belirtecin tamamını, iki noktadan önceki rakamlarla birlikte kopyalayın.',
        'Bale’nin ödeme belirteci başka bir şeydir ve burada çalışmaz. Botun kendi belirteci gerekir.',
        'Belirteç, botun şifresi gibidir. Kimseye vermeyin, destek ekibine bile.',
      ],
    },
    {
      title: 'Belirteci buraya girin',
      body: [
        'Eklentiyi henüz kurmadıysanız önce bu sayfanın üstündeki **Kur** düğmesine basın. Sonra belirteci bu sayfaya girin ve **Bağla** düğmesine basın.',
        'Genellikle birkaç saniye, bazen bir iki dakika sürer. Botun adını gördüğünüzde bağlanmış demektir.',
      ],
      slot: 'connect',
    },
    {
      title: 'Bir deneme mesajı gönderin',
      body: [
        'Kendi Bale hesabınızla botun adresini açın, örneğin `https://ble.ir/myshop_bot`',
        '**شروع** (Başlat) düğmesine basın ve bir mesaj yazın.',
        'Mesaj **Gelen Kutusu**’nda görünmeli. Oradan yanıtlayın ve yanıtın Bale’ye ulaştığını kontrol edin.',
      ],
    },
    {
      title: 'Botun adresini müşterilerinize verin',
      body: [
        'Botun adresini bu sayfanın **Bağlantı** bölümünden kopyalayın; web sitenize, e-posta imzanıza, faturalarınıza ve kartvizitinize ekleyin.',
        'Botun adı ve açıklaması bu panelden değiştirilemez; bunları Bale’nin BotFather’ında ayarlarsınız.',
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
    'Önceki sohbetler ve ayarlar kalır. Yeniden açtığınızda bot eskisi gibi çalışır; tekrar bağlamanız gerekmez.',
  ],
  remove: [
    'Botun bu çalışma alanıyla bağlantısı kesilir ve belirteci sunucularımızdan silinir.',
    'Önceki sohbetler ve mesajlar Gelen Kutusu’nda kalır. Botun ayarları ve metinleri de saklanır; ileride yeniden bağlarsanız baştan yazmanız gerekmez.',
    'Botun kendisi Bale’den silinmez, adresi de aynı kalır.',
  ],
  limits: [
    'Önce müşterinin bota yazması gerekir. Buradan sohbet başlatamazsınız.',
    'Müşteriden 20 MB’a kadar fotoğraf, ses, MP4 video, PDF ve metin dosyası gelir; bu sınırı botlar için Bale koyar. Word, Excel ve zip dosyaları gelmez; sohbette yalnızca müşterinin bir dosya gönderdiği yazar.',
    'Gelen Kutusu’ndan 10 MB’a kadar görsel, 25 MB’a kadar PDF ve metin dosyası gönderebilirsiniz.',
    'Çıkartma sabit bir görsel, konum haritayı açan bir bağlantı, kişi kartı ise metin olarak gelir.',
    'Bot, her müşteriyle özel sohbet içindir. Gruplara eklemeyin.',
    'Bir çalışma alanına bir Bale botu bağlanır ve bir bot yalnızca bir çalışma alanında çalışır.',
    'Botu kullananların sayısı artınca Bale, botun çalışmaya devam etmesi için sahibinden kimlik doğrulaması ister. Bunu Bale’nin BotFather’ında, **ارتقا به سطح ۲** (2. seviyeye yükselt) bölümünde yaparsınız.',
  ],
  privacy: [
    'Yazan herkesin adı, kullanıcı adı ve profil fotoğrafı, mesajları ve dosyalarıyla birlikte bu çalışma alanında saklanır.',
    'Botun belirteci şifrelenir ve bir daha kimseye gösterilmez, size bile.',
    'Belirteci eline geçiren kişi botunuz adına mesaj yazabilir. Sızdığını düşünüyorsanız Bale’nin BotFather’ında iptal edin, yenisini alın ve **Bağlantı** bölümünde **Belirteci değiştir** ile girin.',
  ],
  problems: [
    {
      title: 'Belirteç kabul edilmiyor',
      body: 'Bir kısmı eksiktir, değiştirilmiştir ya da bot belirteci yerine ödeme belirtecini girmişsinizdir. Botun belirtecini Bale’nin BotFather’ıyla olan sohbetinizde bulun (4. adım) ve tamamını yeniden kopyalayın.',
    },
    {
      title: 'Botun başka bir çalışma alanında bağlı olduğu yazıyor',
      body: 'Bir bot yalnızca bir çalışma alanına bağlanabilir. Diğer çalışma alanında bağlantısını kesin ya da burası için başka bir bot oluşturun.',
    },
    {
      title: 'Müşterilerin mesajları Gelen Kutusu’na gelmiyor',
      body: 'Önce eklentinin açık olduğundan emin olun. Ardından **Bağlantı** bölümünde **Bağlantıyı kontrol et** düğmesine, sorun gösterirse **Onar** düğmesine basın. Aynı botu başka bir hizmete veya programa da verdiyseniz oradan kaldırın; bir bot aynı anda tek bir hizmetle çalışır.',
    },
    {
      title: 'Yanıtınız bir müşteriye ulaşmıyor',
      body: 'Diğer müşteriler yanıt alıyorsa bu müşteri botu engellemiştir. Engeli kendisi kaldırana kadar ona mesaj gitmez.',
    },
    {
      title: 'Bot çalışıyordu, birden durdu',
      body: 'Belirteç Bale’nin BotFather’ında değiştirilmiş veya iptal edilmiştir. Yeni belirteci Bale’nin BotFather’ından alın ve **Bağlantı** bölümünde **Belirteci değiştir** ile girin. Sohbetleriniz ve ayarlarınız olduğu gibi kalır.',
    },
    {
      title: 'Müşterinin dosyasının alınamadığı yazıyor',
      body: 'Dosya 20 MB’tan büyüktür, türü kabul edilmiyordur ya da planınızın depolama alanı doludur; nedeni mesajın içinde yazar. Müşteriden dosyayı görsel veya daha küçük bir PDF olarak göndermesini isteyin. Depolama alanı doluysa daha büyük bir plana geçin ya da **Bilgi Bankası** içindeki **Dosyalar** bölümünden artık gerekmeyen dosyaları silin.',
    },
  ],
  faq: [
    {
      title: 'Telegram botundan farkı nedir?',
      body: 'Aynı şeyin Bale’deki hâlidir. Telegram botunuz Bale’de çalışmaz; orada ayrı bir bot oluşturursunuz. İkisinin mesajları da aynı Gelen Kutusu’na gelir.',
    },
    {
      title: 'Botun belirtecini kaybettim. Ne yapmalıyım?',
      body: 'Önce Bale’nin BotFather’ının botu oluşturduğunuzda gönderdiği mesaja bakın; belirteç onun içindedir. Bulamazsanız Bale’nin BotFather’ında eski belirteci iptal edip yenisini alın (4. adım). Sonra onu **Bağlantı** bölümünde **Belirteci değiştir** ile girin.',
    },
    {
      title: 'Zaten kullandığım bir botu bağlayabilir miyim?',
      body: 'Evet. Yalnızca şunu bilin: Buraya bağlandıktan sonra mesajları bu Gelen Kutusu’na gelir, önceki hizmete artık ulaşmaz.',
    },
    {
      title: 'Henüz yazmamış müşterilere mesaj gönderebilir miyim?',
      body: 'Hayır. Sohbeti müşterinin başlatması gerekir. Botun adresini görecekleri bir yere koyun.',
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
      body: 'Kapatmak geçicidir: bağlantı kalır ama hiçbir şey alınmaz ve gönderilmez. Bağlantıyı kesmek belirteci siler; böylece başka bir bot bağlayabilirsiniz. Kaldırmak aynısını yapar ve eklentiyi de bu çalışma alanından çıkarır. Üçünde de sohbetleriniz ve ayarlarınız kalır.',
    },
  ],
};

export default guide;
