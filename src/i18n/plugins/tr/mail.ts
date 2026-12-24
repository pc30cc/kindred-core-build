/**
 * The mailbox plugins (Gmail, Yahoo Mail) and what their connection panel
 * says (`mailbox`: the same for both). Mounted in `plugins`.
 */
import type { pluginsMailEn } from '../en/mail';

export const pluginsMailTr: typeof pluginsMailEn = {
  gmail: {
    name: 'Gmail',
    description: 'Gmail’inizi paneldeki E-posta Kutusu’nda okuyun, kendi adresinizden yanıtlayın. E-postalarınız Gmail’de kalır.',
    connect: 'Google ile bağlan',
    beforeConnect: {
      mailbox: 'Müşterilerinizin yazdığı Gmail adresiyle giriş yapın. Yanıtlarınız bu adresten gönderilir.',
      permissions: 'Google iki izin ister: e-postalarınızı okumak ve göndermek. İkisini de işaretleyin; aksi hâlde posta kutusu bağlanmaz.',
    },
    afterDisconnect: {
      stops: 'Bu posta kutusu artık E-posta Kutusu bölümünde görünmez; e-postaları burada okunmaz ve yanıtlanmaz.',
      access: 'Gmail’inize erişimimiz sona erer.',
      kept: 'E-postalarınız Gmail’de kalır. Orada hiçbir şey silinmez ve taşınmaz.',
    },
  },
  yahoomail: {
    name: 'Yahoo Mail',
    description: 'Yahoo Mail’inizi paneldeki E-posta Kutusu’nda okuyun, kendi adresinizden yanıtlayın.',
    connect: 'Yahoo ile bağlan',
    beforeConnect: {
      mailbox: 'Müşterilerinizin yazdığı Yahoo adresiyle giriş yapın. Yanıtlarınız bu adresten gönderilir.',
      permissions: 'Yahoo, e-postalarınızı okumak ve göndermek için izin ister. **Agree** (Kabul ediyorum) düğmesine basın; aksi hâlde posta kutusu bağlanmaz.',
    },
    afterDisconnect: {
      stops: 'Bu posta kutusu artık E-posta Kutusu bölümünde görünmez; e-postaları burada okunmaz, yanıtlanmaz ve yeni e-postalar kopyalanmaz.',
      access: 'Yahoo Mail’inize erişimimiz sona erer.',
      kept: 'E-postalarınız Yahoo’da kalır. Buraya kopyalanmış olanlar da saklanır; ekleri planınızın depolama alanında yer tutmaya devam eder.',
    },
  },
  mailbox: {
    openInbox: 'E-posta Kutusu’nu aç',
    reconnect: 'Yeniden bağlan',
    reconnectHint: 'Giriş sayfasında yine aynı posta kutusunu seçin.',
    wasDisconnected: 'Bu posta kutusunun çalışma alanıyla bağlantısı kesildi. E-postalarınızı burada okuyup yanıtlamak için yeniden bağlayın.',
    disconnect: 'Bağlantıyı kes',
    disconnectTitle: '{{name}} bağlantısı kesilsin mi?',
    disconnectBody: 'Burada yeniden kullanmak için tekrar bağlamanız gerekir.',
    switchOffInstead: 'Yalnızca bir süre durdurmak istiyorsanız kapatmanız yeterli.',
    cancel: 'Bağlı kalsın',
    disconnected: '{{name}} bağlantısı kesildi.',
  },
};
