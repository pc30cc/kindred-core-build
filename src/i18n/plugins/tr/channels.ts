/**
 * The messaging plugins (Telegram, Bale, WhatsApp, Instagram, X): name, what
 * each does, the fields it is connected with, and `messenger`, the texts the
 * five share. `{{provider}}` is the plugin's own name. Mounted in `plugins`.
 */
import type { pluginsChannelsEn } from '../en/channels';

export const pluginsChannelsTr: typeof pluginsChannelsEn = {
  messenger: {
    /** Meta's Messenger, still to come. */
    name: 'Messenger',
    loadFailed: 'Bu bölüm yüklenemedi.',
    connect: {
      submit: 'Bağla',
      stored: 'Belirteçler ve anahtarlar şifrelenir, bir daha gösterilmez.',
      connectedAs: 'Bağlı hesap: {{account}}',
      checking: {
        title: '{{provider}} ile kontrol ediliyor…',
        body: 'Genellikle birkaç saniye sürer.',
      },
      finishing: {
        title: '{{provider}} hâlâ bağlanıyor…',
        body: 'Bir iki dakika sürebilir. Bu sayfadan ayrılabilirsiniz, işlem kendiliğinden devam eder.',
      },
    },
    account: {
      title: 'Bağlı hesap',
      open: 'Hesaba git',
      name: 'Adı',
      lastOutbound: 'Son gönderilen mesaj',
      link: 'Müşterileriniz için bağlantı',
      linkHint: 'Web sitenize, sosyal medya profilinize veya e-posta imzanıza koyun; müşteriler size bu adresten yazsın.',
    },
    webhook: {
      title: 'Mesajların geldiği adres',
      openTitle: 'Bağlandı. Meta’da birkaç adım kaldı',
      testTitle: 'Meta adresi doğruladı. Şimdi bir deneme mesajı gönderin',
      callbackUrl: 'Geri çağırma adresi (Callback URL)',
      verifyToken: 'Doğrulama belirteci (Verify token)',
      notYet: 'Yukarıdaki değerleri girip “Bağla” düğmesine bastığınızda adres ve doğrulama belirteci burada görünür.',
      waiting: 'Meta bu adresi henüz doğrulamadı. Orada kaydettiğinizde burası kendiliğinden değişir.',
      confirmed: 'Meta bu adresi doğruladı: {{date}}',
      receiving: 'Mesajlar bu adrese geliyor.',
      signed: 'Her mesajın gerçekten Meta’dan geldiğini kontrol ediyoruz.',
      unsigned: 'App secret olmadan bir mesajın gerçekten Meta’dan geldiğini kontrol edemeyiz. “Yeni bilgileri gir” düğmesiyle ekleyin.',
    },
    care: {
      title: 'Bağlantı yönetimi',
      hint: 'Mesajlar gelmiyorsa önce “Bağlantıyı kontrol et” düğmesine, sorun çıkarsa “Onar” düğmesine basın.',
      check: 'Bağlantıyı kontrol et',
      repair: 'Onar',
      repaired: '{{provider}} bağlantısı yeniden kuruldu.',
    },
    check: {
      credential: {
        good: '{{provider}} erişimimiz geçerli.',
        unknown: '{{provider}} henüz yanıt vermedi. Bir dakika sonra yeniden kontrol edin.',
      },
      registered: 'Mesajlar doğru adrese gönderiliyor.',
      confirmed: 'Geri çağırma adresimiz Meta’da kayıtlı.',
      number: 'Numara kayıtlı.',
      account: 'Meta bu hesabın mesajlarını bize gönderiyor.',
      waiting: '{{provider}} tarafında bekleyen mesaj: {{count}}. Genellikle birkaç dakika içinde gelir.',
      message: {
        good: 'Son gelen mesaj: {{date}}',
        unknown: 'Henüz mesaj gelmedi. Denemek için başka bir hesaptan mesaj gönderin.',
      },
    },
    replace: {
      token: 'Belirteci değiştir',
      tokenHint: 'Aynı botun yeni belirtecini girin. Sohbetleriniz ve ayarlarınız kalır.',
      details: 'Yeni bilgileri gir',
      detailsHint: 'Örneğin yeni bir belirteç oluşturduysanız aynı hesabın tüm bilgilerini yeniden girin. Sohbetleriniz ve ayarlarınız kalır.',
      signIn: 'Yeniden giriş yap',
      signInHint: '{{provider}} sayfasında aynı hesapla giriş yapın. Sohbetleriniz ve ayarlarınız kalır.',
      switchesOn: '{{provider}} şu anda kapalı; yeniden bağlandığında açılır.',
      submit: 'Kaydet ve kontrol et',
    },
    disconnect: {
      action: 'Bağlantıyı kes',
      hint: 'Bağlantıyı keserseniz {{provider}} mesajları gelmez. İstediğiniz zaman yeniden bağlayabilirsiniz.',
      hintBlocked: 'Bağlantıyı keserseniz şimdilik yeniden bağlayamazsınız.',
      title: '{{provider}} bağlantısı kesilsin mi?',
      body: '{{provider}} mesajları artık buraya gelmez ve buradan yanıt gitmez.',
      secret: 'Belirteç ve anahtarlar sunucularımızdan silinir. Yeniden bağlamak için onları tekrar girmeniz gerekir.',
      kept: 'Önceki sohbetler Gelen Kutusu’nda kalır. Bu eklentinin metinleri ve ayarları da saklanır.',
      cancel: 'Bağlı kalsın',
      done: '{{provider}} bağlantısı kesildi.',
    },
    ai: {
      title: 'Önce kim yanıtlasın?',
      team: 'Yalnızca ekip',
      teamHint: 'Tüm mesajlar doğrudan operatörlerinize gider.',
      assistant: 'Önce yapay zekâ asistanı',
      assistantHint: 'Asistan yanıtlar, gerektiğinde sohbeti ekibe devreder.',
      settings: 'Yapay zekâ asistanı ayarları',
      silent: {
        plan: {
          title: 'Yapay zekâ asistanı planınızda yok',
          body: 'Planınıza eklenene kadar tüm mesajlar ekibe gider.',
        },
        platform: {
          title: 'Yapay zekâ asistanı şu anda kullanılamıyor',
          body: 'Mesajlar şimdilik ekibe gidiyor. Böyle devam ederse destek ekibimizle iletişime geçin.',
        },
        off: {
          title: 'Bu çalışma alanının yapay zekâ asistanı kapalı',
          body: 'Siz açana kadar burada yanıt vermez, mesajlar ekibe gider.',
        },
        suggests: {
          title: 'Yapay zekâ asistanı yalnızca operatörlere öneri sunuyor',
          body: 'Müşteriye kendisi bir şey göndermez. Müşterileri yanıtlaması için çalışma biçimini ayarlarından değiştirin.',
        },
        offlineOnly: {
          title: 'Yapay zekâ asistanı yalnızca kimse çevrimiçi değilken yanıtlıyor',
          body: 'Bir operatör çevrimiçi olduğu sürece mesajlar ekibe gider. Bunu asistanın ayarlarından değiştirebilirsiniz.',
        },
      },
    },
    away: {
      title: 'Yanıtlayacak kimse yokken',
      hint: 'Hiçbir operatör çevrimiçi olmadığında veya çalışma saatleriniz dışında, yapay zekâ asistanı da yanıtlamıyorsa geçerlidir.',
      notice: 'Müşteriye haber ver',
      noticeHint: 'Müşteri şu anda kimsenin çevrimiçi olmadığını okur. Mesaj, yazdığı her satırdan sonra tekrarlanmaz.',
      closed: 'Desteğin kapalı olduğunu söyle',
      closedHint: 'Müşteri desteğin kapalı olduğunu okur, menüde de yalnızca sorular ve makaleler görünür. {{provider}} yazmasını engellemez: yazdıkları yine Gelen Kutunuza gelir.',
    },
    text: {
      title: 'Müşterinin okuduğu metinler',
      languages: 'Metinlerin dili',
      reset: 'Varsayılan metne dön',
      count: '{{count}} / {{limit}}',
      welcome: 'Karşılama mesajı',
      welcomeHint: {
        ai: 'Yapay zekâ asistanı müşteriyi kendisi karşılar. Müşteri bu mesajı menüyü açtığında görür.',
        start: 'Müşteri sohbeti başlattığında menünün üstünde görünür.',
        written: 'Müşteri `/menu` yazıp menüyü açtığında menünün üstünde görünür.',
      },
      offlineNotice: 'Kimse çevrimiçi değilken gönderilen mesaj',
      offlineLocked: 'Destek kapalıyken gönderilen mesaj',
      offlineInputHint: 'Boş mesaj kutusundaki metin',
      offlineInputHintHint: 'Yukarıdaki mesajla birlikte, müşterinin yazdığı yerde soluk renkte görünür ve müşteri menüyü yeniden açana kadar kalır.',
      departments: 'Departman seçimi',
      departmentsHint: 'Yalnızca çalışma alanınızda iki veya daha fazla sohbet departmanı varsa gönderilir. Müşteri, ekibe giden ilk mesajından sonra birini seçer; yapay zekâ asistanı yanıtladığı sürece bir şey sorulmaz.',
      deptTitle: 'Soru',
      deptHint: 'Sorunun altındaki açıklama',
      deptConfirmed: 'Seçimden sonra',
      deptConfirmedHint: '`{{mark}}` ifadesini metinde bırakın; yerine departmanın adı gelir.',
      deptChange: 'Departman değiştirme düğmesi',
      menuTitle: 'Menünün başlığı',
      menuHint: 'Başlığın altındaki metin',
      back: '“Geri” düğmesi',
      faqTitle: 'Sayfanın başlığı',
      faqHint: 'Başlığın altındaki metin',
      faqEmpty: 'Henüz soru yokken',
      guidesTitle: 'Sayfanın başlığı',
      guidesHint: 'Başlığın altındaki metin',
      guidesEmpty: 'Henüz makale yokken',
      prev: '“Önceki sayfa” düğmesi',
      next: '“Sonraki sayfa” düğmesi',
    },
    menu: {
      entries: 'Menüde neler var?',
      opens: {
        ai: 'Önce yapay zekâ asistanı yanıtlıyorsa müşteriyi kendisi karşılar. Müşteri menüyü `/new` yazarak açar.',
        start: 'Müşteri **Start** (Başlat) düğmesine basınca veya `/menu` yazınca menü açılır.',
        written: '{{provider}} içinde menü kendiliğinden açılmaz; müşteri `/menu` yazarak açar. Bunu profilinizde veya bir yanıtta belirtin.',
      },
      faq: 'Sık sorulan sorular',
      faqHint: 'Bilgi Bankanızdaki soru ve yanıtlar, her soru bir düğme; çoksa birkaç sayfada.',
      faqManage: 'Soru ve yanıtları düzenle',
      guides: 'Yardım makaleleri',
      guidesHint: 'Bilgi Bankanızda yayınlanan makaleler; müşteri sohbetin içinde düz metin olarak okur. Görseller ve bağlantı adresleri gösterilmez, çok uzun makaleler kısaltılır.',
      guidesManage: 'Makaleleri düzenle',
      newAlways: '“Yeni sohbet” her zaman menüdedir; yalnızca kimse çevrimiçi değilken gönderilen mesajın altında bulunmaz. Karşılama mesajını ve menüyü yeniden gösterir; Gelen Kutunuzdaki sohbet devam eder.',
      words: 'Menünün metinleri',
      main: 'İlk sayfa',
      names: 'Seçeneklerin adları',
      commandsHint: 'Müşteriler bu adları düğmelerde ve {{provider}} komut listesinde görür.',
      commandsLanguage: 'Bu liste her zaman tek dildedir: {{language}}.',
      buttonsHint: '{{provider}} düğmelerinde yer azdır; uzun adlar kesilir.',
      label: {
        start: 'Başlat',
        new: 'Yeni sohbet',
        faq: 'Sık sorulan sorular',
        guides: 'Yardım makaleleri',
      },
      faqPage: 'Sorular sayfası',
      guidesPage: 'Makaleler sayfası',
      preview: '{{provider}} içindeki görünümü',
    },
    profile: {
      title: '{{provider}} profiliniz',
      hint: 'Burada kaydettikleriniz {{provider}} profilinize yansır. Boş bıraktığınız alan orada hiçbir şeyi değiştirmez.',
      hintBot: 'Burada kaydettikleriniz {{provider}} profilinize yansır. Bir açıklamayı boşaltırsanız orada da silinir. Ad boş bırakılamaz.',
      save: '{{provider}} profiline kaydet',
      delay: 'Değişikliğin {{provider}} içinde herkese görünmesi birkaç dakika sürebilir.',
      putBack: '“{{field}}” boş olamaz; önceki metin geri geldi.',
    },
    save: {
      save: 'Kaydet',
      saving: 'Kaydediliyor…',
      discard: 'Değişikliklerden vazgeç',
      unsaved: 'Kaydedilmemiş değişiklikleriniz var.',
      clean: 'Her şey kaydedildi.',
      done: 'Değişiklikler kaydedildi.',
    },
    leave: {
      title: 'Kaydetmeden ayrılıyor musunuz?',
      body: 'Burada yaptığınız değişiklikler kaybolur.',
      leave: 'Kaydetmeden ayrıl',
      stay: 'Bu sayfada kal',
    },
  },

  telegram: {
    name: 'Telegram',
    description: 'Müşterilerin Telegram botunuza yazdığı mesajları Gelen Kutusu’ndan yanıtlayın; tüm ekiple veya yapay zekâ asistanıyla.',
    lastInbound: 'Son gelen mesaj',
    never: 'Hiçbir zaman',
    afterDisconnect: 'Botun kendisi Telegram’da kalır, adresi değişmez.',
    field: {
      bot_token: {
        label: 'Botun belirteci (token)',
        hint: 'BotFather size gönderir. Tamamını, iki noktadan önceki rakamlarla birlikte kopyalayın.',
        wrong: 'Bu belirteç eksik. Belirteç birkaç rakam ve iki noktayla başlar, ardından uzun bir dizi gelir.',
      },
    },
    profile: {
      name: {
        label: 'Botun adı',
        hint: 'Müşteriler sohbetin üstünde görür.',
      },
      shortDescription: {
        label: 'Kısa açıklama',
        hint: 'Botun profilinde ve adresi paylaşıldığında yanında görünür.',
      },
      description: {
        label: 'Açıklama',
        hint: 'Müşteri Başlat düğmesine basmadan önce, boş sohbette görünür.',
      },
      elsewhere: 'Botun fotoğrafı buradan değiştirilemez. BotFather’da `/setuserpic` komutuyla ayarlayın.',
    },
  },
  bale: {
    name: 'Bale',
    description: 'Müşterilerin Bale’deki botunuza yazdığı mesajları Gelen Kutusu’ndan yanıtlayın; tüm ekiple veya yapay zekâ asistanıyla.',
    afterDisconnect: 'Botun kendisi Bale’de kalır, adresi değişmez.',
    field: {
      bot_token: {
        label: 'Botun belirteci (token)',
        hint: 'Bale’nin BotFather’ı size gönderir. Tamamını, iki noktadan önceki rakamlarla birlikte kopyalayın. Ödeme belirteci burada çalışmaz.',
        wrong: 'Bu belirteç eksik. Belirteç birkaç rakam ve iki noktayla başlar, ardından uzun bir dizi gelir.',
      },
    },
  },
  whatsapp: {
    name: 'WhatsApp',
    description: 'WhatsApp işletme numaranıza gelen mesajları Gelen Kutusu’nda alın ve oradan yanıtlayın.',
    afterDisconnect: 'Meta’daki uygulamanız, numaranız ve WhatsApp hesabınız olduğu gibi kalır.',
    field: {
      phone_number_id: {
        label: 'Numara kimliği (Phone number ID)',
        hint: 'Meta’daki uygulamanızın **API Setup** sayfasında. Telefon numarasının kendisi değildir.',
        wrong: 'Bu kimlik yalnızca rakamlardan oluşur; boşluk, artı işareti veya tire içermez.',
      },
      business_account_id: {
        label: 'WhatsApp hesap kimliği (WhatsApp Business Account ID)',
        hint: 'Aynı sayfada, ilk kimliğin yanında. Meta buna **Messaging account ID** de diyebilir.',
        wrong: 'Bu kimlik yalnızca rakamlardan oluşur; boşluk, artı işareti veya tire içermez.',
      },
      access_token: {
        label: 'Erişim belirteci (Access token)',
        hint: 'Sistem kullanıcınızın belirteci. **API Setup** sayfasındaki geçici belirteç kısa sürede geçersiz olur.',
        wrong: 'Bu belirteç eksik. Belirteç, boşluk içermeyen uzun bir dizidir.',
      },
      app_secret: {
        label: 'App secret',
        hint: '**App settings**, ardından **Basic** sayfasında. Her mesajın gerçekten Meta’dan geldiğini bununla kontrol ederiz.',
        wrong: 'Bu, App secret değil. App secret harf ve rakamlardan oluşur; yanındaki sayı App ID değeridir.',
      },
      pin: {
        label: 'Altı haneli PIN',
        hint: 'Yalnızca numara yeniyse veya iki adımlı doğrulaması varsa. Yeni numara için kendiniz belirleyin ve not edin.',
        wrong: 'PIN tam olarak altı rakamdır.',
      },
    },
    profile: {
      shortDescription: {
        label: 'Hakkında (About)',
        hint: 'WhatsApp profilinizdeki kısa satır.',
      },
      description: {
        label: 'İşletme açıklaması',
        hint: 'Müşteriler işletme profilinizi açtığında okur.',
      },
      elsewhere: 'Görünen adı ve fotoğrafı [WhatsApp Manager](https://business.facebook.com/wa/manage/home/) içinde değiştirirsiniz. Yeni adı önce Meta inceler.',
    },
  },
  instagram: {
    name: 'Instagram',
    description: 'Instagram direkt mesajlarını Gelen Kutusu’nda alın ve hesabın şifresini paylaşmadan tüm ekiple yanıtlayın.',
    afterDisconnect: 'Instagram hesabınız ve Meta’daki uygulamanız olduğu gibi kalır.',
    field: {
      ig_account_id: {
        label: 'Instagram hesap kimliği',
        hint: 'Meta’daki uygulamanızda, belirtecin yanında. `1784` ile başlayan bir sayıdır, kullanıcı adınız değildir.',
        wrong: 'Bu kimlik yalnızca rakamlardan oluşur. Kullanıcı adınızı buraya yazmayın.',
      },
      access_token: {
        label: 'Erişim belirteci (Access token)',
        hint: 'Meta’daki uygulamanızın **API setup with Unified login** sekmesinden.',
        wrong: 'Bu belirteç eksik. Belirteç, boşluk içermeyen uzun bir dizidir.',
      },
      page_id: {
        label: 'Facebook Sayfa kimliği',
        hint: 'Kılavuzumuzu izlediyseniz boş bırakın. Yalnızca bir Facebook Sayfasına ait belirteçler içindir.',
        wrong: 'Bu kimlik yalnızca rakamlardan oluşur. Yoksa alanı boş bırakın.',
      },
      app_secret: {
        label: 'App secret',
        hint: '**App settings**, ardından **Basic** sayfasında. Her mesajın gerçekten Meta’dan geldiğini bununla kontrol ederiz.',
        wrong: 'Bu, App secret değil. App secret harf ve rakamlardan oluşur; yanındaki sayı App ID değeridir.',
      },
    },
  },
  x: {
    name: 'X (Twitter)',
    description: 'İşletmenizin X hesabına gelen direkt mesajları Gelen Kutusu’ndan yanıtlayın. Mesaj okuma ve gönderme ücretini X alır.',
    afterDisconnect: 'X’teki uygulamanız ve krediniz kalır. Erişimi tamamen geri almak için uygulamayı X hesabınızın ayarlarından kaldırın.',
    address: {
      label: 'Geri dönüş adresi',
      hint: 'X uygulamanızda **Callback URI / Redirect URL** alanına hiçbir şeyini değiştirmeden yapıştırın.',
      notReady: 'Geri dönüş adresi bizim tarafımızda henüz hazır değil. Destek ekibimizle iletişime geçin.',
    },
    field: {
      clientId: {
        label: 'Client ID',
        hint: 'X uygulamanızda **Keys & Tokens** altında, **OAuth 2.0 Keys** bölümünde.',
      },
      clientSecret: {
        label: 'Client Secret',
        hint: 'X bunu yalnızca bir kez gösterir. Elinizde yoksa aynı yerde yenisini oluşturun.',
      },
      wrong: 'Bu değer eksik görünüyor. Boşluk olmadan yeniden kopyalayın.',
    },
    storedApp: 'X uygulamanız kayıtlı',
    anotherApp: 'Başka bir uygulama kullan',
    savedApp: 'Kayıtlı uygulamayı kullan',
    continue: 'X ile devam et',
    opening: 'X açılıyor…',
    continueHint: 'X’in kendi sayfasında giriş yapıp buraya dönersiniz. Şifrenizi hiçbir zaman görmeyiz.',
  },
};
