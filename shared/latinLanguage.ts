/**
 * Which language a text in Latin letters is written in, as far as its words
 * say so: Turkish, English, another one, or not known.
 *
 * One rule for the AI agent (server/services/ai-agent/language.ts) and the
 * Inbox's canned replies (src/lib/inboxLanguage.ts):
 *   - the letters a-z are no sign of English; English words are;
 *   - ğ, ş, ı and İ are Turkish. ç, ö and ü are not proof: German, French,
 *     Spanish and Portuguese write them too;
 *   - Turkish is often typed without its own letters ("siparisim nerede"), so
 *     the words are compared with those letters folded away. A word that is
 *     also an English, German, French or Spanish one is not in the list;
 *   - "ok", an order number, a link, a name or an address is not a language.
 */

const words = (text: string): ReadonlySet<string> => new Set(text.trim().split(/\s+/));

/** Turkish, folded to a-z. */
const TURKISH = words(`
  merhaba merhabalar selam selamlar slm mrb gunaydin gunler aksamlar geceler hosgeldiniz hosbulduk
  tesekkur tesekkurler tesekkurlerimi tsk tskler tskr sagol sagolun eyvallah lutfen buyurun kusura
  evet hayir tamam tamamdir olur olmaz oldu olmadi olmuyor olacak olarak olan olsun olabilir belki tabii elbette
  nasil nasilsin nasilsiniz nerede nerde neredeyim nereden nereye neresi neden nicin nedir neler neyi hangi hangisi hangileri
  kac kaca kacta kactir kadar zaman kimse kimin kime
  yok yokmu varmi varmis vardi yoktu mudur mudurler midir misin misiniz musun musunuz miyim miyiz muyum muyuz
  icin gibi daha degil degilim ancak fakat cunku eger henuz hemen simdi bugun yarin dunku sonra artik
  cok biraz fazla hic butun diger ayni baska boyle soyle sadece kendi yani iste
  bana benim beni bende bize bizim bizi siz sizi sizin sizde onlar onlarin onun bunu bunun buna bunlar burada buradan buraya orada surada
  bir birsey bisey bilgi bilgisi bilgileri bilgilerim yardim yardimci yardiminiz istek talep talebim talebi sorun sorunum sorunu soru sorum sorumu sorular
  siparis siparisi siparisim siparisimi siparisimin siparisler siparislerim siparislerimi siparise siparisin siparisiniz
  urun urunu urunun urune urunler urunleri urunlerin urunde urununuz urunum urunumu
  kargo kargom kargomu kargosu kargoya kargoda kargodan kargolar kargonuz kargolandi
  odeme odemem odememi odemeyi odemesi odemeler odemede taksit taksitle taksitli havale kapida kartim kartimi karti kartla kartiyla kartimdan
  iade iadem iadesi iadeyi iadeler iadesini degisim degistirmek degisiklik iptal iptali
  fiyat fiyati fiyatlar fiyatlari fiyatini fiyatlariniz fiyatta ucret ucreti ucretsiz ucretli ucretleri ucretler indirim indirimi indirimli indirimler kampanya kampanyasi kampanyalar
  teslimat teslimati teslim gonderim gonderimi gonderi gonderir gonderin gonderdim gonderiyor gonderilir gonderildi paketi paketim paketler paketleri paketiniz
  abonelik aboneligi aboneligim aboneligimi hesap hesabi hesabim hesabima hesabimi uyelik uyeligim uye sifre sifrem sifremi sifreyi giris cikis kayit kaydi
  stokta stogu stoklarda beden bedeni bedenim renk rengi renkler renkleri adres adresi adresim adresimi numara numarasi numaram numarasini telefonum telefonumu faturam faturasi faturami
  temsilci temsilcisi temsilciye temsilciyle temsilcisiyle musteri hizmetleri hizmetlerine yetkili yetkiliye magaza magazaniz magazada
  calisma calisiyor calismiyor acik kapali saatleri saat saatte gunde haftada
  almak alabilir vermek gormek bakmak yapmak etmek ettim etti edin yaptim geldi gelmedi gelir gelecek gelsin ulasmadi ulasti ulasabilirim
  istiyorum istiyoruz isterim istemiyorum lazim gerek gerekli gerekiyor mumkun hakkinda ilgili dolayi karsi
  guzel kolay iyiyim iyiyiz bozuk eksik yanlis hata hatasi hatali kirik hasarli gecersiz bos
  peki anladim anlamadim naber gorusuruz hayirli canli insanla numaraniz sepet sepete sepetim randevu randevum olmak
  siyah beyaz kirmizi mavi yesil teklif toptan satis
  kadin erkek cocuk ayakkabi canta elbise almanyaya yurtdisi yurtdisina turkce turkiye
`);

/** Endings only Turkish words have, whole words, folded. */
const TURKISH_ENDING = new RegExp(`^(?:${[
  '[a-z]{2,}[iu]yor(?:um|uz|sun|sunuz|lar|du|dum|duk|mu|musunuz)?', // geliyor, yapıyorum
  '[a-z]{2,}[ae]bilir(?:im|iz|sin|siniz|ler|mi|miyim|miyiz|misiniz)?', // yapabilir, alabilir miyim
  '[a-z]{2,}(?:ecek|acak)(?:lar|ler|siniz|mi|ti)?', // gelecek, olacak
  '[a-z]{3,}(?:madim|medim|madik|medik|dirir|tirir)', // almadım, bulamadık
  '[a-z]{3,}(?:larim|lerim|lariniz|leriniz|larimi|lerimi|larinizi|lerinizi)', // ürünleriniz
  '[a-z]{4,}(?:iniz|unuz)(?:i|u|de|da|den|dan)?', // siteniz, mağazanızda
].join('|')})$`);

/** Turkish words other languages have too: a sign only beside a certain one, or each other. */
const TURKISH_WEAK = words('satin acaba biz var mi mu bu su o ne ve de da ki ben sen iyi gun ama son en ile ya az her para kart paket stok stokta plan telefon destek hala once size kim yeni');

/** English words nobody writes in a Turkish sentence. */
const ENGLISH = words(`
  the and is are were my your yours our their his its you we they she it this that these those there here
  what where when why how which who whose whom does did doing done have has had having been being
  want wants need needs would could should cannot might must please thanks thank sorry
  with without for from of about into than then them because but until while during before after between
  hi hello hey morning evening afternoon welcome bye goodbye yes yeah
  help helps buy buying bought ship ships shipped shipping deliver delivers delivered delivery arrive arrived arrives send sent receive received
  order orders ordered ordering refund refunds refunded return returns returned exchange cancel cancelled canceled cancellation
  price prices pricing cost costs cheap cheaper cheapest discount discounts pay paid paying payment payments invoice invoices charge charged
  available availability stocked track tracking package parcel item items product products sizes colour colours colors blue yellow
  opening hours close closed today tomorrow yesterday week weeks month months year years day days hour minutes
  any anyone anything some someone something nothing everything every much many more most less few already again never always often soon just also only
  speak talk human customer question questions problems issue issues broken wrong missing damaged
  know tell show find found look looking think give get gets getting got make made take takes took use using used work works working worked
  like love great nice better best bad same different other another
  password accounts subscription subscribe address phone number late early
  let lot lots able expensive located website
`);

/** English words other languages or product names have too: several together say English. */
const ENGLISH_WEAK = words('a i in on to do me no not can at an be or as if by so was will am off out up go her he us size card open now see new black white green free small large medium next come came old good long back one two all support plan service agent person problem account color name stock sale');

/** German, French, Spanish, Portuguese and Italian, folded. */
const OTHER = words(`
  ich ist sind nicht und oder aber wo wie wann warum welche welcher welches haben habe kann kannst konnen konnte mochte mochten bitte danke hallo guten gruss
  brauche sprechen hilfe ware adresse heute morgen geliefert
  mein meine meinen meiner ihre ihr ihnen sie wir uns euch dieser diese dieses eine einen einem einer kein keine mit fur nach von zum zur noch schon gibt auch wurde werden wird
  bestellung bestellen lieferung lieferzeit liefern versand versandkosten rechnung zahlung bezahlen kostet kosten ruckgabe zuruck geld grosse farbe vielen dank
  parler personne aide produit adresse bientot recu recevoir
  je vous nous sont mes votre vos notre une avec dans pour sans mais pas quand quel quelle quels quelles combien comment pourquoi que qui
  bonjour bonsoir merci commande commander livraison livrer livrez colis paiement remboursement taille couleur coute puis voudrais voulez avez suis ete etre cette ces
  unos unas esta este estos donde cuando cuanto cuantos cuanta porque quiero quisiera puedo puede pueden tiene tienen tengo hay hola gracias buenos buenas dias tardes
  pedido pedidos envio envios enviar entrega devolucion reembolso precio precios cuesta talla pagar pago muy tienda
  meu minha meus minhas seu sua voce voces nao obrigado obrigada quanto onde custa fazer encomenda entregam ola bom boa
  hablar necesito ayuda devolver producto direccion recibido llega falar preciso ajuda produto
  ciao grazie quando ordine spedizione vorrei sono della
`);

/** Their articles and prepositions: names and brands carry them ("La Casa de Papel"). */
const OTHER_WEAK = words('la le les el los las paket der die das den dem des du de del il lo un une et est es mi con por en que tu mon ma sur como para');

/** Letters no other of these languages writes. */
const TURKISH_LETTER = /[ğĞşŞıİ]/;

/*
 * The patterns below run on what a visitor writes, in the server and in the
 * operator's browser, so two rules hold for them:
 * - a long text without a space is not read again from each of its letters
 *   (every part begins at a border or has a longest length);
 * - no lookbehind: Safari before 16.4 does not load a page that holds one.
 */
/** Links and addresses say nothing about the language around them. */
const LINKS = /\b(?:https?:\/\/|www\.)\S+|(?:^|\s)\S{1,64}@\S+|(^|[^\w-])[\w-]{1,63}(?:\.[\w-]{1,63}){0,5}\.(?:com|net|org|ir|tr|io|app|ai|shop|store|co|de|fr|es)\b\S*/giu;
/** "don't", "it's", "I'm", "you're", "we'll": only English contracts this way. */
const ENGLISH_CONTRACTION = /(^|[^\p{L}\p{M}])(?:[a-z]+n['’]t|(?:i|you|we|they|he|she|it|that|what|where|there)['’](?:m|s|re|ve|ll|d))(?![\p{L}\p{M}])/giu;
/** "var mı", "olur mu" typed without Turkish letters, "iyi günler". */
const TURKISH_PHRASE = /(?:^|[^\p{L}\p{M}])(?:var m[iı]|yok mu|ne kadar|ne zaman|kim var|iyi (?:gun|gün|aksam|akşam|gece|calis|çalış)\p{L}*)(?![\p{L}\p{M}])/giu;

const FOLDED: Record<string, string> = { ı: 'i', ß: 'ss', æ: 'ae', œ: 'oe', ø: 'o', ł: 'l' };

/** Lower case, without accents, dots and cedillas: "Şifremi" is "sifremi". */
function fold(word: string): string {
  return word.toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '').replace(/[ıßæœøł]/g, (c) => FOLDED[c]);
}

export type LatinLanguage = 'tr' | 'en' | 'other' | 'unknown';

export interface LatinReading {
  language: LatinLanguage;
  /** How many signs of each were found. */
  turkish: number;
  english: number;
  /** German, French, Spanish and the like. */
  other: number;
}

export function readLatinLanguage(text: string | null | undefined): LatinReading {
  let rest = String(text ?? '').normalize('NFC').replace(LINKS, (_, before: string | undefined) => `${before ?? ''} `);
  let english = 0;
  rest = rest.replace(ENGLISH_CONTRACTION, (_, before: string) => { english += 1; return `${before} `; });
  let turkish = (rest.match(TURKISH_PHRASE) || []).length;
  let other = 0;
  let weakTurkish = 0;
  let weakEnglish = 0;
  let weakOther = 0;
  // A Turkish name inside another language's sentence counts half a word.
  let names = 0;
  for (const token of rest.match(/[\p{Script=Latin}\p{M}]+/gu) || []) {
    const word = fold(token);
    if (TURKISH.has(word) || (word.length > 5 && TURKISH_ENDING.test(word))) turkish += 1;
    else if (TURKISH_LETTER.test(token)) {
      if (/^\p{Lu}/u.test(token)) names += 1; else turkish += 1;
    } else if (ENGLISH.has(word)) english += 1;
    else if (OTHER.has(word)) other += 1;
    if (TURKISH_WEAK.has(word)) weakTurkish += 1;
    if (ENGLISH_WEAK.has(word)) weakEnglish += 1;
    if (OTHER_WEAK.has(word)) weakOther += 1;
  }
  // A shared word only adds to a language that has a sign of its own; English
  // small words also speak for themselves when a sentence has several.
  if (turkish || names) turkish += weakTurkish / 2;
  turkish += names / 2;
  if (english || weakEnglish >= 3) english += weakEnglish / 2;
  if (other || weakOther >= 3) other += weakOther / 2;
  // An equal count is Turkish: English words travel into Turkish, not the other way.
  const top = Math.max(turkish, english, other);
  const language: LatinLanguage = top === 0 ? 'unknown' : turkish === top ? 'tr' : english === top ? 'en' : 'other';
  return { language, turkish, english, other };
}
