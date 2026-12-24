import type { PluginGuide } from '../types';

const guide: PluginGuide = {
  benefits: [
    {
      title: 'Telegram mesajları diğer sohbetlerin yanında',
      body: 'Müşterilerin botunuza yazdığı her mesaj Gelen Kutusu’na düşer, ekip oradan yanıtlar. Bir telefonu elden ele dolaştırmanız gerekmez.',
    },
    {
      title: 'Kendi adınızla',
      body: 'Müşteriler bir çalışanın kişisel hesabıyla değil, işletmenizin botuyla konuşur. Botun adını ve açıklamasını bu panelden ayarlarsınız.',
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
    'Bir Telegram hesabı. Botu bu hesapla oluşturursunuz.',
    'Başka bir hizmete bağlı olmayan bir bot. Botunuz yoksa bu adımlarda oluşturursunuz.',
    'Bu çalışma alanında sahip veya yönetici rolü.',
  ],
  steps: [
    {
      title: 'Telegram’da BotFather’ı açın',
      body: [
        '[BotFather](https://t.me/BotFather) sayfasına gidin. Telegram’ın bot oluşturmaya yarayan resmî botudur.',
        'Adının yanında mavi tik olmalı. Tik yoksa resmî bot değildir, onunla devam etmeyin.',
        '**Start** (Başlat) düğmesine basın.',
      ],
    },
    {
      title: 'Botu oluşturun ve adını gönderin',
      body: [
        'Zaten bir botunuz varsa 4. adıma geçin. Yoksa `/newbot` komutunu gönderin.',
        'Müşterilerin sohbetin üstünde göreceği adı gönderin, örneğin mağazanızın adını. Sonradan değiştirebilirsiniz.',
      ],
    },
    {
      title: 'Bota bir kullanıcı adı verin',
      body: [
        'En az beş karakter olmalı; yalnızca İngilizce harf, rakam ve alt çizgi (`_`) kullanın. Ad `bot` ile bitmeli, örneğin `myshop_bot`',
        'Bu ad alınmışsa başka bir ad gönderin.',
        'Botun adresi bu addan oluşur; kısa ve kalıcı bir ad seçin.',
      ],
    },
    {
      title: 'Botun belirtecini kopyalayın',
      body: [
        'BotFather size bir belirteç (token) gönderir: birkaç rakam, iki nokta ve uzun bir dizi. Şuna benzer: `123456789:AAE…`',
        'Botunuz zaten var mı? `/mybots` komutunu gönderin, botu seçin ve **API Token** düğmesine basın.',
        'Belirtecin tamamını, iki noktadan önceki rakamlarla birlikte kopyalayın.',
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
        'Kendi Telegram hesabınızla botun adresini açın, örneğin `https://t.me/myshop_bot`',
        '**Start** (Başlat) düğmesine basın ve bir mesaj yazın.',
        'Mesaj **Gelen Kutusu**’nda görünmeli. Oradan yanıtlayın ve yanıtın Telegram’a ulaştığını kontrol edin.',
      ],
    },
    {
      title: 'Botun adresini müşterilerinize verin',
      body: [
        'Botun adresini bu sayfanın **Bağlantı** bölümünden kopyalayın; web sitenize, Instagram profilinize, e-posta imzanıza ve kartvizitinize ekleyin.',
        'Botun adını ve açıklamasını bu sayfanın **Profil** bölümünde tamamlayın. Fotoğrafını BotFather’da `/setuserpic` komutuyla koyarsınız.',
      ],
    },
  ],
  check: [
    'Bu sayfanın üstünde **Etkin** durumunu ve botunuzun adını görürsünüz.',
    'Deneme mesajı birkaç saniye içinde Gelen Kutusu’na geldi.',
    'Gelen Kutusu’ndan yazdığınız yanıt aynı Telegram sohbetine ulaştı.',
  ],
  turnOff: [
    'Bot Telegram’da kalır, ancak mesajları buraya gelmez ve kimse yanıt almaz; ne ekipten ne de yapay zekâ asistanından.',
    'Bu sürede bota yazılan mesajlar saklanmaz ve yeniden açtığınızda da gelmez.',
    'Önceki sohbetler ve ayarlar kalır. Yeniden açtığınızda bot eskisi gibi çalışır; tekrar bağlamanız gerekmez.',
  ],
  remove: [
    'Botun bu çalışma alanıyla bağlantısı kesilir ve belirteci sunucularımızdan silinir.',
    'Önceki sohbetler ve mesajlar Gelen Kutusu’nda kalır. Botun ayarları ve metinleri de saklanır; ileride yeniden bağlarsanız baştan yazmanız gerekmez.',
    'Botun kendisi Telegram’dan silinmez. Artık istemiyorsanız BotFather’a `/deletebot` komutunu gönderin; bu işlem geri alınamaz.',
  ],
  limits: [
    'Önce müşterinin bota yazması gerekir. Telegram, botların sohbet başlatmasına izin vermez.',
    'Müşteriden 20 MB’a kadar fotoğraf, ses, MP4 video, PDF ve metin dosyası gelir; bu sınırı botlar için Telegram koyar. Word, Excel ve zip dosyaları gelmez; sohbette yalnızca müşterinin bir dosya gönderdiği yazar.',
    'Gelen Kutusu’ndan 10 MB’a kadar görsel, 25 MB’a kadar PDF ve metin dosyası gönderebilirsiniz.',
    'Çıkartma sabit bir görsel, konum haritayı açan bir bağlantı, kişi kartı ve anket ise metin olarak gelir. Canlı konumun yalnızca başladığı noktayı görürsünüz.',
    'Bot, her müşteriyle özel sohbet içindir. Gruplara eklemeyin.',
    'Bir çalışma alanına bir Telegram botu bağlanır ve bir bot yalnızca bir çalışma alanında çalışır.',
  ],
  privacy: [
    'Yazan herkesin adı, kullanıcı adı, profil fotoğrafı ve Telegram dili, mesajları ve dosyalarıyla birlikte bu çalışma alanında saklanır.',
    'Telegram, müşterinin telefon numarasını bota vermez. Gerekiyorsa sohbette sorun.',
    'Botun belirteci şifrelenir ve bir daha kimseye gösterilmez, size bile.',
  ],
  problems: [
    {
      title: 'Belirteç kabul edilmiyor',
      body: 'Genellikle bir kısmı eksiktir ya da belirteç BotFather’da değiştirilmiştir. BotFather’a `/mybots` komutunu gönderin, botu seçin, **API Token** düğmesine basın ve tamamını yeniden kopyalayın.',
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
      body: 'Belirteç BotFather’da değiştirilmiş veya iptal edilmiştir. Yeni belirteci BotFather’dan alın ve **Bağlantı** bölümünde **Belirteci değiştir** ile girin. Sohbetleriniz ve ayarlarınız olduğu gibi kalır.',
    },
    {
      title: 'Müşterinin dosyasının alınamadığı yazıyor',
      body: 'Dosya 20 MB’tan büyüktür, türü kabul edilmiyordur ya da planınızın depolama alanı doludur; nedeni mesajın içinde yazar. Müşteriden dosyayı görsel veya daha küçük bir PDF olarak göndermesini isteyin. Depolama alanı doluysa daha büyük bir plana geçin ya da **Bilgi Bankası** içindeki **Dosyalar** bölümünden artık gerekmeyen dosyaları silin.',
    },
  ],
  faq: [
    {
      title: 'Botun belirtecini kaybettim. Ne yapmalıyım?',
      body: 'BotFather’a `/mybots` komutunu gönderin, botu seçin ve **API Token** düğmesine basın. Belirtecin başkasının eline geçtiğini düşünüyorsanız **Revoke current token** düğmesine de basın. Eski belirteç hemen geçersiz olur; yenisini alın ve **Bağlantı** bölümünde **Belirteci değiştir** ile girin.',
    },
    {
      title: 'Zaten kullandığım bir botu bağlayabilir miyim?',
      body: 'Evet. Yalnızca şunu bilin: Buraya bağlandıktan sonra mesajları bu Gelen Kutusu’na gelir, önceki hizmete artık ulaşmaz.',
    },
    {
      title: 'Henüz yazmamış müşterilere mesaj gönderebilir miyim?',
      body: 'Hayır. Telegram, botun ilk yazan olmasına izin vermez. Botun adresini müşterilerin göreceği yerlere koyun, sohbeti onlar başlatsın.',
    },
    {
      title: 'Yapay zekâ asistanı Telegram’da da yanıt verir mi?',
      body: 'Planınızda varsa ve açıksa evet. **Mesajlar** bölümünde önce yapay zekâ asistanının mı yoksa yalnızca ekibin mi yanıtlayacağını seçersiniz.',
    },
    {
      title: 'Botun adını ve fotoğrafını nereden değiştiririm?',
      body: 'Adı ve açıklamayı bu sayfanın **Profil** bölümünden. Fotoğrafı BotFather’dan: `/setuserpic` komutunu gönderin, botu seçin ve fotoğrafı yollayın.',
    },
    {
      title: 'Müşteriler menüyü nasıl açar?',
      body: '**Start** (Başlat) düğmesine basarak veya `/menu` yazarak. Önce yapay zekâ asistanı yanıtlıyorsa müşteriyi kendisi karşılar; menü `/new` yazınca açılır.',
    },
    {
      title: 'Kapatmak, bağlantıyı kesmek ve kaldırmak arasındaki fark nedir?',
      body: 'Kapatmak geçicidir: bağlantı kalır ama hiçbir şey alınmaz ve gönderilmez. Bağlantıyı kesmek belirteci siler; böylece başka bir bot bağlayabilirsiniz. Kaldırmak aynısını yapar ve eklentiyi de bu çalışma alanından çıkarır. Üçünde de sohbetleriniz ve ayarlarınız kalır.',
    },
  ],
};

export default guide;
