/**
 * What an AI answer states exactly, held against what it was given
 * (docs/visitor-widget/P2E.md §6): links, e-mail addresses, phone numbers,
 * order ids and codes, prices, percentages, durations and other numbers.
 *
 * An answer in another language writes the same fact in another shape
 * (`1,299.90 €` is `1.299,90 €`, «۲ میلیون تومان» is `2 Millionen Toman` or
 * `20,000,000 Rial`), so numbers are compared by value, in every reading their
 * separators allow, and a price with its currency. What a shape could mean is
 * always read in the answer's favour; what no reading finds in the sources is
 * `missing`, and an answer with one is never sent as it is. Links, addresses,
 * phone numbers, codes and ids are compared whole, never as a part of a longer
 * one; a date by day, month and year together, a time by hour and minute.
 *
 * Pure. No lookbehind (shared code also runs in browsers), every pattern bounded.
 */
import { protectText } from './translationProtect.js';

export type FactKind = 'link' | 'email' | 'phone' | 'code' | 'money' | 'percent' | 'duration' | 'number';

export interface AnswerFact {
  kind: FactKind;
  /** As written. */
  text: string;
  start: number;
  end: number;
}

export interface AnswerFactCheck {
  /** How many facts the answer states. */
  checked: number;
  /** Not in the sources: the answer must not be sent with these. */
  missing: AnswerFact[];
  /** What the sources neither say nor contradict (a year, a small count, a length they give in words): recorded, never a reason by themselves. */
  unsure: AnswerFact[];
}

// ─── Numbers ──────────────────────────────────────────────────────────────

/** Any script's digits and signs as Latin ones, one character for one, so that positions stay. */
function latin(text: string): string {
  return text.replace(/\p{Nd}/gu, (digit) => {
    const code = digit.codePointAt(0)!;
    let zero = code;
    while (code - zero < 9 && /\p{Nd}/u.test(String.fromCodePoint(zero - 1))) zero -= 1;
    return digit.length === 1 ? String(code - zero) : digit;
  }).replace(/٫/g, '.').replace(/٬/g, ',').replace(/٪/g, '%').replace(/[\u00a0\u202f\u2009]/g, ' ').replace(/[\u200e\u200f\u2066-\u2069]/g, ' ')
    // «۲/۵ میلیون» is 2.5 million.
    .replace(/(\d)\/(?=\d{1,2} ?(?:میلیون|میلیارد|هزار|درصد|تومان|کیلو|گیگ|متر))/g, '$1.');
}

/** Groups of three by a space or an apostrophe, then any run of digits, dots and commas. */
const NUM = '\\d{1,3}(?:[ \'’]\\d{3}){1,4}(?!\\d)(?:[.,]\\d{1,2}(?!\\d))?|\\d+(?:[.,]\\d+){0,6}';
const MULTIPLIER: ReadonlyArray<readonly [RegExp, number]> = [
  [/^(?:millionen|millions?|million|millones|mill[oó]n|milh[oõ]es|milh[aã]o|milion[iy]?|milione|miljoen|mio\.?|mln\.?|milyon|млн\.?|миллион\p{L}*|мільйон\p{L}*|میلیون|مليون|ملايين|ملیون|מיליון|मिलियन|juta|jt|mn)/iu, 1e6],
  [/^(?:tausend|thousand|mille|mil|mila|duizend|тыс\.?|тысяч\p{L}*|тис\.?|тисяч\p{L}*|tys\.?|tysi[ąę]c\p{L}*|هزار|ألف|آلاف|الف|ہزار|אלף|אלפי|हज़ार|हजार|ribu|rb|bin|k)/iu, 1e3],
  [/^(?:billion|milliarden?|milliard\p{L}*|mrd\.?|miliard\p{L}*|milyar|میلیارد|مليار|миллиард\p{L}*|мільярд\p{L}*)/iu, 1e9],
  [/^(?:लाख|لاکھ|lakh)/iu, 1e5],
  [/^(?:万|萬|만)/u, 1e4], [/^(?:亿|億|억)/u, 1e8], [/^(?:千|천)/u, 1e3], [/^(?:百만)/u, 1e6],
];

/** Every value a number's separators allow: "1.299" is 1299 and 1.299, "49,90" is 49.9. */
function readings(raw: string): number[] {
  const text = raw.replace(/[ '’]/g, '');
  const signs = [...text.matchAll(/[.,]/g)].map((m) => ({ sign: m[0], at: m.index! }));
  if (!signs.length) return [Number(text)];
  const last = signs[signs.length - 1];
  const decimals = text.length - last.at - 1;
  const kinds = new Set(signs.map((s) => s.sign));
  const whole = Number(text.replace(/[.,]/g, ''));
  const split = Number(`${text.slice(0, last.at).replace(/[.,]/g, '')}.${text.slice(last.at + 1)}`);
  if (kinds.size === 2) return [split];
  if (signs.length > 1) return [whole];
  return decimals === 3 && last.at <= 3 && !text.startsWith('0') ? [whole, split] : [split];
}

const same = (a: number, b: number): boolean => Math.abs(a - b) < 0.005;
const meets = (a: readonly number[], b: readonly number[]): boolean => a.some((x) => b.some((y) => same(x, y)));

// ─── What stands beside a number ──────────────────────────────────────────

/** A currency as its signs and words; `irr` is counted in Rial, so a Toman is ten. The longer sign first. */
const CURRENCIES: ReadonlyArray<readonly [readonly string[], number, string]> = [
  [['brl'], 1, 'r\\$|brl|reais'], [['cad'], 1, 'ca\\$|cad'], [['aud'], 1, 'au?\\$|aud'],
  [['usd'], 1, 'us\\$|usdt?|us-dollar|dollars?|d[oó]lar(?:es|ów|y|a)?|dollari?|доллар\\p{L}*|долар\\p{L}*|دلار|دولار(?:ات)?|ڈالر|דולר(?:ים)?|डॉलर|美元|美金|米ドル|ドル|달러'],
  [['usd', 'cad', 'aud'], 1, '\\$'],
  [['eur'], 1, '€|eur|euros?|avro|евро|євро|یورو|يورو|יורו|אירו|यूरो|欧元|ユーロ|유로'],
  [['gbp'], 1, '£|gbp|pounds?|pfund|sterlin|پوند'],
  [['try'], 1, '₺|tl|try|liras?|lire|لیر|ليرة|лир\\p{L}*|里拉|リラ|리라|लीरा'],
  [['irr'], 10, 'tomans?|tom[aá]n(?:es)?|irt|تومان|تومن|تومانا?|تومان|ٹومان|туман\\p{L}*|томан\\p{L}*|טומאן|टोमन|तोमान|图曼|土曼|トマン|토만'],
  [['irr'], 1, 'irr|rials?|riales?|ریال|риал\\p{L}*|ріал\\p{L}*|ריאל|रियाल|里亚尔|リヤル|리알'],
  [['irr', 'sar'], 1, '﷼|ريال(?:ات)?'], [['sar'], 1, 'sar|riyals?'], [['aed'], 1, 'aed|dirhams?|درهم|درهما'],
  [['rub'], 1, '₽|rub|рубл\\p{L}*|руб\\.?|rubel|rubles?|روبل'], [['uah'], 1, '₴|uah|грн\\.?|гривн\\p{L}*|гривен\\p{L}*'],
  [['pln'], 1, 'zł|pln|złot\\p{L}*|zloty'], [['inr', 'pkr'], 1, 'rs\\.?|rupees?|rupien|روپے|روپیہ|रुपये|रुपए|रु\\.?|रुपया'], [['inr'], 1, '₹|inr'], [['pkr'], 1, 'pkr'],
  [['idr'], 1, 'rp\\.?|idr|rupiah'], [['jpy', 'cny'], 1, '¥|￥'], [['jpy'], 1, 'jpy|円|日元|yen|エン|엔(?![가-힣])'], [['cny'], 1, 'cny|rmb|元|人民币|yuan'],
  [['krw'], 1, '₩|krw|원|won'], [['ils'], 1, '₪|ils|nis|ש"ח|ש״ח|שקל(?:ים)?|shekels?'], [['chf'], 1, 'chf|franken'],
  [['sek', 'nok', 'dkk'], 1, 'kr\\.?|kronor|kroner'], [['sek'], 1, 'sek'], [['nok'], 1, 'nok'], [['dkk'], 1, 'dkk'], [['czk'], 1, 'kč|czk|korun\\p{L}*'],
  [['huf'], 1, 'ft|huf|forint'], [['ron', 'mdl'], 1, 'lei|leu'], [['ron'], 1, 'ron'], [['kwd', 'iqd', 'jod', 'bhd', 'dzd', 'tnd', 'rsd'], 1, 'دینار|دينار\\p{L}*|dinars?'],
  [['iqd'], 1, 'iqd'], [['kwd'], 1, 'kwd'], [['qar'], 1, 'qar'], [['egp', 'lbp', 'syp', 'sdg'], 1, 'جنيه\\p{L}*|ليرة لبنانية'], [['egp'], 1, 'egp'], [['mad'], 1, 'mad'], [['afn'], 1, 'afn|افغانی'],
  [['thb'], 1, '฿|thb|baht'], [['vnd'], 1, '₫|vnd'], [['php'], 1, '₱|php'], [['myr'], 1, 'rm|myr|ringgit'], [['sgd'], 1, 's\\$|sgd'], [['hkd'], 1, 'hk\\$|hkd'], [['mxn'], 1, 'mxn'], [['zar'], 1, 'zar'],
  [['kzt'], 1, '₸|kzt|тенге'], [['azn'], 1, '₼|azn|manat'], [['gel'], 1, '₾|gel'], [['bgn'], 1, 'лв\\.?|bgn'],
];
const MONEY = CURRENCIES.map(([codes, factor, words]) => ({ codes, factor, at: new RegExp(`^(?:${words})(?![a-zA-Z\\u00c0-\\u024f])`, 'iu'), ends: new RegExp(`(?:^|[^\\p{L}])(?:${words})$`, 'iu') }));

const PERCENT = /^(?:%|％|percent|per cent|prozent|pour ?cent|por ?cien(?:to)?|por ?cento|per ?cento|procent\p{L}*|процент\p{L}*|відсот\p{L}*|درصد|بالمئة|بالمائة|في المئة|فیصد|אחוז(?:ים)?|प्रतिशत|फ़ीसदी|फीसदी|百分之|パーセント|퍼센트|프로|persen|yüzde)/iu;
/** "each", "per month": what a price is divided for. */
const PER = /(?:^|[^\p{L}])(?:per|each|pro|je|jeweils|par|chacun|chaque|por|cada|al|ciascun\p{L}*|ogni|à|na|за|на|каждый|кожн\p{L}*|هر|ماهانه|ماهی|لكل|شهري\p{L}*|başına|aylık|her|प्रति|हर|فی|לכל|masing)(?!\p{L})|每|ごと|あたり|마다|당(?!\p{L})/iu;
const PERCENT_BEFORE = /(?:%|％|yüzde|百分之)$/iu;

/** Minutes of a unit, and its words in the twenty languages that are no other word in one of them. */
const DURATIONS: ReadonlyArray<readonly [number, RegExp]> = [
  [1, /^(?:minut\p{L}{0,3}(?!\p{L})|menit|dakika|минут\p{L}*|хвилин\p{L}*|دقیقه|دقيقة|دقائق|منٹ|דקות|דקה|मिनट|分钟|分間|分|분)/iu],
  [60, /^(?:hours?|stunden?|heures?|horas?|uur|uren|godzin\p{L}*|saat|час(?:а|ов|ы)?(?!\p{L})|годин\p{L}*|ساعت|ساعة|ساعات|گھنٹ|שעות|שעה|घंट|घण्ट|小时|小時|時間|시간)/iu],
  [1440, /^(?:days?|(?:werk|arbeits|kalender)?tage?n?(?!\p{L})|jours?|d[ií]as?(?!\p{L})|giorn[oi]|dag(?:en)?(?!\p{L})|werkdagen|dzień|дн(?:я|ей|і|ів)(?!\p{L})|день|gün|iş günü|روز(?! ?(?:شنبه|یک|دو|سه|چهار|پنج|جمعه))|يوم|أيام|ايام|دن|ימים|יום|दिन|天|个工作日|個工作日|营业日|日|일)/iu],
  [10080, /^(?:weeks?|wochen?|semaines?|semanas?|settiman[ae]|week|weken|недел\p{L}*|тижн\p{L}*|tygodn\p{L}*|tydzień|hafta|minggu|هفته|أسبوع|أسابيع|اسبوع|ہفت|שבוע|सप्ताह|हफ़्त|हफ्त|周|週間|个星期|주(?!문|소))/iu],
  [43200, /^(?:months?|monate?n?|mois|meses|mes[ei](?!\p{L})|mês(?!\p{L})|maand(?:en)?|месяц\p{L}*|місяц\p{L}*|miesi[ąę]c\p{L}*|bulan|ماه|شهر|أشهر|شهور|مہین|ماہ|חודש|महीन|माह|个月|個月|か月|ヶ月|カ月|개월)/iu],
  [525600, /^(?:years?|jahre?n?|ann[ée]es?|años?|ann[oi](?!\p{L})|anos?(?!\p{L})|jaar|jaren|год(?:а|ы)?(?!\p{L})|лет(?!\p{L})|рок(?:и|ів|у)?(?!\p{L})|yıl|sene|tahun|سال|سنة|سنوات|שנים|שנה|साल|वर्ष|年|년)/iu],
];

/**
 * Units that are an everyday word in another language (the German "an" is no
 * year, the Italian "ora" also means now): only right after the number, in the
 * languages that write them so, and where the word is singular beside a one.
 */
const NEAR_DURATIONS: ReadonlyArray<{ minutes: number; at: RegExp; in?: readonly string[]; one?: true }> = [
  { minutes: 1, at: /^min(?:\.|(?!\p{L}))/iu }, { minutes: 1, at: /^dk(?!\p{L})/iu, in: ['tr'] },
  { minutes: 60, at: /^(?:h|hrs?|std)(?!\p{L})/iu }, { minutes: 60, at: /^ore(?!\p{L})/iu, in: ['it'] }, { minutes: 60, at: /^ora(?!\p{L})/iu, in: ['it'], one: true }, { minutes: 60, at: /^jam(?!\p{L})/iu, in: ['id'] },
  { minutes: 1440, at: /^dni(?!\p{L})/iu, in: ['pl'] }, { minutes: 1440, at: /^hari(?!\p{L})/iu, in: ['id'] },
  { minutes: 43200, at: /^mes(?!\p{L})/iu, in: ['es'], one: true }, { minutes: 43200, at: /^ay(?!\p{L})/iu, in: ['tr'] },
  { minutes: 525600, at: /^ans(?!\p{L})/iu, in: ['fr'] }, { minutes: 525600, at: /^an(?!\p{L})/iu, in: ['fr'], one: true },
  { minutes: 525600, at: /^(?:lata?|rok)(?!\p{L})/iu, in: ['pl'] }, { minutes: 525600, at: /^عام(?!\p{L})/u, in: ['ar'] },
];

/** What may stand between a number and its unit in an answer: "3 business days", "49 US Dollar". A source is read past any word. */
const BETWEEN = /^(?:business|working|work|calendar|full|whole|consecutive|additional|more|extra|free|next|first|us|u\.s\.|canadian|australian|volle|vollen|ganze|weitere|weiteren|kostenlose|kostenlosen|ersten|nächsten|prochains|premiers|derniers|primeros|próximos|primi|prossimi|primeiros|volle|eerste|рабочих|рабочие|рабочего|календарных|полных|робочих|робочі|календарних|повних|kolejnych|pierwszych|pełnych|iş|takvim|tam|abd|कार्य|कारोबारी|کاروباری|اول|کاری|американских)$/iu;

/** Sizes and measures: the number beside one is held as it is. */
const UNITS: ReadonlyArray<readonly [string, RegExp]> = ([
  ['kb', 'kb|kilobytes?|кб|کیلوبایت|كيلوبايت'],
  ['mb', 'mb|mo|megabytes?|megabajt\\p{L}*|мб|мегабайт\\p{L}*|مگابایت|مگ|ميجابايت|ميغابايت|एमबी|मेगाबाइट|ایم بی|メガバイト|메가바이트|兆'],
  ['gb', 'gb|go|gigabytes?|gigaoctets?|gigabajt\\p{L}*|гб|гигабайт\\p{L}*|гігабайт\\p{L}*|گیگابایت|گیگ|جيجابايت|غيغابايت|جيجا|ג׳יגה|ג\'יגה|גיגה|जीबी|गीगाबाइट|جی بی|ギガバイト|기가바이트|기가'],
  ['tb', 'tb|to|terabytes?|téraoctets?|тб|терабайт\\p{L}*|ترابایت|تيرابايت|टीबी|テラバイト|테라바이트'],
  ['mbps', 'mbps|mbit/s|mbit|мбит/с'], ['kwh', 'kwh|кВт·ч'], ['kw', 'kw|квт'], ['w', 'w|watts?|вт|вт\\.|وات'], ['v', 'v|volts?|вольт|ولت'], ['mah', 'mah|мач'],
  ['mg', 'mg|мг'], ['kg', 'kg|kilos?|kilogra\\p{L}*|кг|килограмм\\p{L}*|кілограм\\p{L}*|کیلو(?:گرم)?|كيلو(?:غرام|جرام)?|كجم|كغ|ק"ג|ק״ג|קילו|किलो(?:ग्राम)?|کلو|公斤|千克|キログラム|キロ|킬로그램|킬로'],
  ['g', 'g|gr|gram(?:s|m|me|mes|mi|mów|os|as)?|гр|грам\\p{L}*|گرم|غرام|جرام|גרם|ग्राम|گرام|克|グラム|그램'],
  ['km', 'km|kilomet\\p{L}*|kilómetros?|quilômetros?|chilometri|км|километр\\p{L}*|кілометр\\p{L}*|کیلومتر|كيلومتر|ק"מ|公里|千米|キロメートル|킬로미터'],
  ['cm', 'cm|centimet\\p{L}*|zentimeter\\p{L}*|см|сантиметр\\p{L}*|سانتی ?متر|سانت|سم|ס"מ|厘米|センチ(?:メートル)?|센티미터'], ['mm', 'mm|мм|میلی ?متر|מ"מ|毫米|ミリ(?:メートル)?|밀리미터'],
  ['m', 'm|m²|m2|meter[sn]?|metr[eoi]s?|mètres?|metrów|м|метр\\p{L}*|متر|מטר(?:ים)?|मीटर|میٹر|平方米|米|メートル|미터'], ['ml', 'ml|мл'], ['l', 'l|lit(?:er|re|ro|ri|ros|res|r|ry|rów)s?|л|литр\\p{L}*|літр\\p{L}*|لیتر|لتر|ליטר|लीटर|升|リットル|리터'],
  ['inch', '"|″|inch(?:es)?|zoll|pouces?|pulgadas?|pollici|polegadas?|дюйм\\p{L}*|اینچ|بوصة|英寸|インチ|인치'], ['px', 'px|пикс\\p{L}*'], ['hz', 'k?hz|mhz|ghz|ггц|мгц'], ['deg', '°c?|℃|grad|درجه'],
] as const).map(([unit, words]) => [unit, new RegExp(`^(?:${words})(?![\\p{L}\\d])`, 'iu')] as const);
/** The French "To", W and V are written with a capital: "9 to 5" is no size, nor is the Polish "o 9 w piątek". */
const NO_UNIT = /^(?:to|mo|go|w|v)(?![\p{L}\d])/u;

// ─── Numbers in words (read in the sources only) ──────────────────────────

const ONES: Record<string, string> = {
  en: 'one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen',
  de: 'ein zwei drei vier fünf sechs sieben acht neun zehn elf zwölf dreizehn vierzehn fünfzehn sechzehn siebzehn achtzehn neunzehn',
  fr: 'un deux trois quatre cinq six sept huit neuf dix onze douze treize quatorze quinze seize dix-sept dix-huit dix-neuf',
  es: 'uno dos tres cuatro cinco seis siete ocho nueve diez once doce trece catorce quince dieciséis diecisiete dieciocho diecinueve',
  it: 'uno due tre quattro cinque sei sette otto nove dieci undici dodici tredici quattordici quindici sedici diciassette diciotto diciannove',
  pt: 'um dois três quatro cinco seis sete oito nove dez onze doze treze catorze quinze dezesseis dezessete dezoito dezenove',
  nl: 'een twee drie vier vijf zes zeven acht negen tien elf twaalf dertien veertien vijftien zestien zeventien achttien negentien',
  tr: 'bir iki üç dört beş altı yedi sekiz dokuz on on_bir on_iki on_üç on_dört on_beş on_altı on_yedi on_sekiz on_dokuz',
  fa: 'یک دو سه چهار پنج شش هفت هشت نه ده یازده دوازده سیزده چهارده پانزده شانزده هفده هجده نوزده',
  ru: 'один два три четыре пять шесть семь восемь девять десять одиннадцать двенадцать тринадцать четырнадцать пятнадцать шестнадцать семнадцать восемнадцать девятнадцать',
  uk: 'один два три чотири пʼять шість сім вісім девʼять десять одинадцять дванадцять тринадцять чотирнадцять пʼятнадцять шістнадцять сімнадцять вісімнадцять девʼятнадцять',
  pl: 'jeden dwa trzy cztery pięć sześć siedem osiem dziewięć dziesięć jedenaście dwanaście trzynaście czternaście piętnaście szesnaście siedemnaście osiemnaście dziewiętnaście',
  id: 'satu dua tiga empat lima enam tujuh delapan sembilan sepuluh sebelas dua_belas tiga_belas empat_belas lima_belas enam_belas tujuh_belas delapan_belas sembilan_belas',
};
/** 20, 30 … 90, and how a language joins them with the ones. */
const TENS: Record<string, readonly [string, (ten: string, one: string) => string[]]> = {
  en: ['twenty thirty forty fifty sixty seventy eighty ninety', (t, o) => [`${t}-${o}`, `${t} ${o}`]],
  de: ['zwanzig dreißig vierzig fünfzig sechzig siebzig achtzig neunzig', (t, o) => [`${o}und${t}`]],
  fr: ['vingt trente quarante cinquante soixante soixante-dix quatre-vingts quatre-vingt-dix', (t, o) => [`${t.replace(/s$/, '')}-${o}`, `${t} et ${o}`]],
  es: ['veinte treinta cuarenta cincuenta sesenta setenta ochenta noventa', (t, o) => [`${t} y ${o}`, ...(t === 'veinte' ? [`veinti${o}`] : [])]],
  it: ['venti trenta quaranta cinquanta sessanta settanta ottanta novanta', (t, o) => [`${t}${o}`]],
  pt: ['vinte trinta quarenta cinquenta sessenta setenta oitenta noventa', (t, o) => [`${t} e ${o}`]],
  nl: ['twintig dertig veertig vijftig zestig zeventig tachtig negentig', (t, o) => [`${o}en${t}`, `${o}ën${t}`]],
  tr: ['yirmi otuz kırk elli altmış yetmiş seksen doksan', (t, o) => [`${t} ${o}`]],
  fa: ['بیست سی چهل پنجاه شصت هفتاد هشتاد نود', (t, o) => [`${t} و ${o}`]],
  ru: ['двадцать тридцать сорок пятьдесят шестьдесят семьдесят восемьдесят девяносто', (t, o) => [`${t} ${o}`]],
  uk: ['двадцять тридцять сорок пʼятдесят шістдесят сімдесят вісімдесят девʼяносто', (t, o) => [`${t} ${o}`]],
  pl: ['dwadzieścia trzydzieści czterdzieści pięćdziesiąt sześćdziesiąt siedemdziesiąt osiemdziesiąt dziewięćdziesiąt', (t, o) => [`${t} ${o}`]],
  id: ['dua_puluh tiga_puluh empat_puluh lima_puluh enam_puluh tujuh_puluh delapan_puluh sembilan_puluh', (t, o) => [`${t} ${o}`]],
};
const MORE_WORDS: ReadonlyArray<readonly [number, string]> = [
  [1, 'a an یه eine einen einem einer une una uma واحد واحدة одну одна'], [2, 'две дві dwie اثنان يومان duas'], [3, 'ثلاثة ثلاث'], [4, 'أربعة أربع'], [5, "خمسة خمس п'ять"], [6, 'ستة ست'], [7, 'سبعة سبع'], [8, 'ثمانية ثماني'], [9, "تسعة تسع дев'ять"],
  [10, 'عشرة عشر'], [12, 'اثنا_عشر اثني_عشر двенадцати'], [14, 'أربعة_عشر'], [15, 'خمسة_عشر'], [18, 'هیجده'], [20, 'عشرون عشرين'], [24, 'أربع_وعشرون أربع_وعشرين'], [30, 'ثلاثون ثلاثين dreissig'], [60, 'ستون ستين'], [90, 'تسعون تسعين'],
  [100, 'hundred one_hundred a_hundred hundert einhundert cent cien ciento cento cem honderd yüz صد یکصد مئة مائة сто sto seratus'],
];

const words = new Map<string, ReadonlyMap<string, number>>();
/** A number's words, one space between two of them, and its value; in one language ("once" is eleven in Spanish only), or in all of them. */
function numberWords(only = ''): ReadonlyMap<string, number> {
  const before = words.get(only);
  if (before) return before;
  const all = new Map<string, number>();
  const put = (word: string, value: number) => { const key = word.replace(/_/g, ' ').toLowerCase(); if (!all.has(key)) all.set(key, value); };
  for (const [language, list] of Object.entries(ONES)) {
    if (only && language !== only) continue;
    const ones = list.split(' ');
    ones.forEach((word, i) => put(word, i + 1));
    const [tens, join] = TENS[language];
    tens.split(' ').forEach((ten, i) => {
      put(ten, (i + 2) * 10);
      // French counts on from sixty and eighty by nineteen.
      ones.slice(0, language === 'fr' ? 19 : 9).forEach((one, j) => join(ten, one).forEach((word) => put(word, (i + 2) * 10 + j + 1)));
    });
  }
  for (const [value, list] of MORE_WORDS) for (const word of list.split(' ')) put(word, value);
  words.set(only, all);
  return all;
}
/** Ten in Turkish, and an everyday word of English. */
const TURKISH_UNIT = /^[ \t]{0,2}(?:iş |tam )?(?:gün|ay|hafta|saat|dakika|yıl)/iu;

// ─── Months ───────────────────────────────────────────────────────────────

const MONTH_LANGUAGES = ['en', 'de', 'fr', 'es', 'it', 'pt', 'nl', 'ru', 'uk', 'pl', 'tr', 'fa-u-ca-gregory', 'ar-EG', 'ar-SY', 'hi', 'he', 'ur', 'id'];
const SHORT_MONTHS = 'jan feb,févr mar,mrz,мар apr,abr,avr,апр - jun,juin jul,juil aug,août,авг sep,sept,сент oct,okt,окт nov,нояб dec,dez,dic,déc,дек';
interface Day { y: number | null; m: number; d: number }

let months: { of: ReadonlyMap<string, number>; names: string } | undefined;
/** Month names of the twenty languages, as they stand alone and beside a day; the Persian calendar's are 101 to 112. */
function monthNames(): NonNullable<typeof months> {
  if (months) return months;
  const of = new Map<string, number>();
  const put = (name: string, m: number) => {
    const key = name.toLowerCase().replace(/\.$/, '');
    if (/\p{L}{2}/u.test(key) && !/\d/.test(key) && key !== 'می' && !of.has(key)) of.set(key, m);
  };
  const add = (locale: string, from: (i: number) => Date, base: number) => {
    const alone = new Intl.DateTimeFormat(locale, { month: 'long', timeZone: 'UTC' });
    const beside = new Intl.DateTimeFormat(locale, { month: 'long', day: 'numeric', timeZone: 'UTC' });
    for (let i = 0; i < 12; i += 1) {
      put(alone.format(from(i)), base + i + 1);
      put(beside.formatToParts(from(i)).find((p) => p.type === 'month')?.value ?? '', base + i + 1);
    }
  };
  for (const locale of MONTH_LANGUAGES) add(locale, (i) => new Date(Date.UTC(2026, i, 10)), 0);
  // The tenth of a Persian month falls about 80 days after the tenth of January.
  for (const locale of ['fa-u-ca-persian', 'en-u-ca-persian']) add(locale, (i) => new Date(Date.UTC(2026, 2, 30) + Math.round(i * 30.6) * 86_400_000), 100);
  SHORT_MONTHS.split(' ').forEach((names, i) => names.split(',').filter(Boolean).forEach((name) => put(name, i + 1)));
  const names = [...of.keys()].sort((a, b) => b.length - a.length).map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  return (months = { of, names });
}

const validDay = (y: number | null, m: number, d: number): Day | null => (m >= 1 && m <= 12 && d >= 1 && d <= 31 ? { y, m, d } : null);
/** What "05/06/2026" can be: the fifth of June, or the sixth of May. */
function daysOf(written: string): Day[] {
  const [a, b, c] = written.split(/[./-]/);
  const [x, y, z] = [a, b, c].map(Number);
  const found: Array<Day | null> = [];
  if (a.length >= 3) found.push(validDay(x, y, z));
  else if (c.length === 2 || c.length === 4) {
    found.push(validDay(z, y, x), validDay(z, x, y));
    if (c.length === 2 && a.length === 2) found.push(validDay(x, y, z));
  }
  return found.filter((d): d is Day => d !== null);
}
const sameYear = (a: number | null, b: number | null): boolean => a === null || b === null || a === b || ((a < 100 || b < 100) && a % 100 === b % 100);
const sameDay = (a: Day, b: Day): boolean => (a.m - b.m) % 100 === 0 && a.d === b.d && sameYear(a.y, b.y);

/** The minutes of the day a time can be: "6:00" is morning or evening, "6 pm" is not. */
function clockOf(hour: number, minute: number, half?: string): number[] | null {
  if (hour > 24 || minute > 59) return null;
  const mark = half?.toLowerCase().replace(/\./g, '');
  if (mark === 'am' || mark === 'pm') return hour > 12 ? null : [((hour % 12) + (mark === 'pm' ? 12 : 0)) * 60 + minute];
  const at = (hour % 24) * 60 + minute;
  return half || hour > 12 ? [at] : [at, (at + 720) % 1440];
}

const JOINED = '\\s{0,2}(?:[-–—~〜～]|to|or|and|bis|oder|und|à|ou|a|o|al?|tot|of|до|или|або|do|lub|تا|یا|إلى|أو|سے|से|至|到|から|에서|sampai|hingga|ile|ila|עד)\\s{0,2}';

interface Amount { codes: readonly string[]; values: number[] }
interface ReadFact extends AnswerFact {
  money?: Amount[];
  values?: number[];
  minutes?: number[];
  /** A size or a measure (UNITS). */
  unit?: string;
  /** What a date can be. */
  days?: Day[];
  /** The minutes of the day a time can be. */
  clock?: number[];
  /** A number that has to be the source's: four digits and more, or one beside the word for an order, an invoice, an account. */
  held?: boolean;
  /** A word is counted by it ("20 users"). */
  counts?: boolean;
  /** Its digits, when nothing separates them. */
  digits?: string;
}
interface Read {
  facts: ReadFact[];
  /** Every number, whatever it counts. */
  numbers: number[];
  /** "24/7" stands in it. */
  always: boolean;
  /** Numbers said in words that are no fact of their own: "three sizes" (a source's only). */
  spoken: Array<{ word: string; value: number }>;
  /** By where a number begins, its value without the word that multiplies it: 2 of "2 million". */
  bare: Map<number, number[]>;
  /** What stays as it is and has no number to compare: a file, a path, @name, a call, a placeholder. */
  kept: string[];
}

/** The word right after a number, or past one word in between ("3 business days", "49 US Dollar"). */
function beside<T>(rest: string, find: (rest: string) => { value: T; length: number } | null, pastAnyWord: boolean): { value: T; length: number } | null {
  const space = /^[ \t]{0,2}/.exec(rest)![0].length;
  const near = find(rest.slice(space));
  if (near) return { value: near.value, length: space + near.length };
  const between = /^[ \t]{0,2}\(?([\p{L}.-]{2,16})[ \t]/u.exec(rest);
  if (!between || !(pastAnyWord || BETWEEN.test(between[1]))) return null;
  const word = between[0].length;
  const far = find(rest.slice(word));
  return far && !/^\p{L}/u.test(rest.slice(word + far.length)) ? { value: far.value, length: word + far.length } : null;
}

const wordEnds = (rest: string, length: number): boolean => !/^[a-zA-Z\u00c0-\u024f]$/.test(rest[length] ?? '') || !/[a-zA-Z\u00c0-\u024f]/.test(rest[length - 1] ?? '');

const LINK_END = '[^\\s<>"«»`。，、！？；（）「」]';
const TOP_LEVEL = 'com|net|org|info|biz|io|ai|app|dev|co|me|shop|store|online|site|xyz|example|ir|tr|de|at|ch|fr|es|it|pt|br|nl|be|ru|ua|pl|in|cn|jp|kr|il|id|pk|uk|us|ca|au|eu|ae|sa|gov|edu';
const LINKS = new RegExp(`(?:https?://|www\\.)${LINK_END}{1,2000}|(?:[a-z0-9-]{1,63}\\.){1,5}[a-z]{2,24}/${LINK_END}{0,2000}`, 'giu');
/** "shop.example", written small: "Danke.Bitte" is a missing space. */
const DOMAINS = new RegExp(`[A-Za-z0-9-]{2,63}(?:\\.[a-z0-9-]{1,63}){0,4}\\.(?:${TOP_LEVEL})(?![\\p{L}\\p{N}-]|\\.[\\p{L}\\p{N}])`, 'gu');
/** A word that says the number after it is an id. */
const ID_WORD = new RegExp('(?:bestell|auftrag|rechnung|sendung|konto|kunden|vertrag|vorgang|nummer|order|invoice|track|account|ticket|reference|number|commande|facture|suivi|compte|dossier|numéro|pedido|factura|cuenta|envío|número|ordine|fattura|spedizion|conto|encomenda|fatura|conta|rastre|factuur|rekening|zending|заказ|счет|счёт|накладн|трек|номер|замовлен|рахун|zamówien|faktur|przesył|numer|sipariş|kargo|hesap|numara|سفارش|فاکتور|رهگیری|مرسوله|حساب|شماره|طلب|فاتورة|شحنة|رقم|आर्डर|ऑर्डर|इनवॉइस|नंबर|آرڈر|انوائس|نمبر|הזמנה|חשבונית|מספר|משלוח|pesanan|resi|nomor|订单|订单号|发票|单号|账号|注文|番号|請求書|주문|송장|번호)'
  + '[\\p{L}\\p{M}]{0,12}[\\s:#.№(]{0,4}(?:(?:nr|no|num|nº|n°|number|nummer|номер|numarası|شماره|رقم|נומר|lautet|ist|is|est|es|è|é|:)[\\s.:#]{0,3}){0,2}$', 'iu');
/** What follows a price and is no counted thing: "49 per month". */
const NOT_COUNTED = /^[ \t]?(?:per|pro|je|par|por|al?|im|ao|na|za|за|на|в|monthly|yearly|month|and|or|und|oder|et|y|e|for|für|incl|inkl|plus|only|just|now|today|و|در|تا|برای|ماهانه|سالانه|ماهیانه|شهري|سنوي|ve|aylık|yıllık|ayda|yılda)(?!\p{L})/iu;
const YEAR = (v: number): boolean => Number.isInteger(v) && ((v >= 1900 && v < 2200) || (v >= 1300 && v < 1500));

interface ReadOptions {
  /** A source: small numbers written as words are read too, and a unit past any one word. */
  source?: boolean;
  /** The language the text is written in, when it is known. */
  language?: string;
}

/** The facts of a text, in order. */
function read(source: string, options: ReadOptions = {}): Read {
  const { source: loose = false, language } = options;
  const base = language?.split('-')[0].toLowerCase();
  const text = latin(source);
  const taken = new Uint8Array(text.length);
  const facts: ReadFact[] = [];
  const numbers: number[] = [];
  const spoken: Read['spoken'] = [];
  const bare = new Map<number, number[]>();
  const kept: string[] = [];
  let always = false;
  const free = (start: number, end: number) => !taken.subarray(start, end).includes(1);
  const add = (kind: FactKind, start: number, end: number, more: Partial<ReadFact> = {}) => {
    taken.fill(1, start, end);
    facts.push({ kind, text: source.slice(start, end), start, end, ...more });
  };
  const each = (pattern: RegExp, visit: (hit: RegExpExecArray) => void) => {
    for (let hit = pattern.exec(text); hit; hit = pattern.exec(text)) visit(hit);
  };

  const links = new RegExp(LINKS);
  each(links, (hit) => {
    // "[https://shop.example](https://shop.example)" is two links.
    const markdown = hit[0].indexOf('](');
    const link = linkEnd(markdown < 0 ? hit[0] : hit[0].slice(0, markdown));
    if (markdown >= 0) links.lastIndex = hit.index + markdown + 2;
    if (text[hit.index - 1] !== '@' && free(hit.index, hit.index + link.length)) add('link', hit.index, hit.index + link.length);
  });
  each(/[\p{L}\d._%+-]{1,64}@[\p{L}\d-]{1,63}(?:\.[\p{L}\d-]{1,63}){1,5}/gu, (hit) => { if (free(hit.index, hit.index + hit[0].length)) add('email', hit.index, hit.index + hit[0].length); });
  each(new RegExp(DOMAINS), (hit) => {
    if (free(hit.index, hit.index + hit[0].length) && !/[@\p{L}\p{N}._-]/u.test(text[hit.index - 1] ?? '')) add('link', hit.index, hit.index + hit[0].length);
  });
  // Bank accounts, with or without their spaces.
  each(/[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,4})?(?![A-Za-z0-9])/g, (hit) => {
    const end = hit.index + hit[0].length;
    if (free(hit.index, end) && !/[\p{L}\d]/u.test(text[hit.index - 1] ?? '') && (hit[0].match(/\d/g) ?? []).length >= 10) add('code', hit.index, end);
  });
  each(/(?:\+|00)?\(?\d{1,5}\)?(?:[ ()./-]{1,3}\d{2,8}){1,6}|(?:\+|00|0)\d{7,14}/g, (hit) => {
    const [start, end] = [hit.index, hit.index + hit[0].length];
    const digits = hit[0].replace(/\D/g, '');
    const phone = /^(?:\+|00|\(?0)/.test(hit[0]) && digits.length >= 8 && digits.length <= 15 && !/^\d{1,4}[./-]\d{1,2}[./-]\d{1,4}$/.test(hit[0])
      && !/^0?\d\.[0-5]\d ?- ?(?:[01]?\d|2[0-4])\.[0-5]\d$/.test(hit[0]); // "09.00-17.00": hours
    if (phone && free(start, end) && !/[\p{L}\d]/u.test(text[start - 1] ?? '')) add('phone', start, end);
  });

  // Dates, each as the days it can be.
  const day = (start: number, end: number, days: Day[], values: number[]) => {
    if (!days.length || !free(start, end) || /[\p{L}\d]/u.test(text[start] === ' ' ? '' : /\d/.test(text[start]) ? (text[start - 1] ?? '').replace(/\D/g, '') : text[start - 1] ?? '')) return false;
    numbers.push(...values);
    add('number', start, end, { days, values });
    return true;
  };
  each(/\d{1,4}[./-]\d{1,2}[./-]\d{1,4}(?!\d)/g, (hit) => {
    if (!/[\p{L}\d/-]/u.test(text[hit.index - 1] ?? '')) day(hit.index, hit.index + hit[0].length, daysOf(hit[0]), hit[0].split(/\D/).map(Number));
  });
  each(/(?:(\d{4})\s?[年년]\s?)?(\d{1,2})\s?[月월]\s?(\d{1,2})\s?[日号號일]/gu, (hit) => {
    const found = validDay(hit[1] ? Number(hit[1]) : null, Number(hit[2]), Number(hit[3]));
    if (found) day(hit.index, hit.index + hit[0].length, [found], hit.slice(1).filter(Boolean).map(Number));
  });
  const { of: monthOf, names } = monthNames();
  const monthDay = (start: number, end: number, name: string, d: string, y: string | undefined) => {
    // "you may 14 days later": the month is written May.
    if (name === 'may' && base !== 'tr') return;
    const found = validDay(y ? Number(y) : null, monthOf.get(name.toLowerCase())! % 100, Number(d));
    if (!found) return;
    const m = monthOf.get(name.toLowerCase())!;
    if (!day(start, end, [{ ...found, m }], [Number(d), ...(y ? [Number(y)] : [])])) return;
    // "12.–15. Dezember": the first day is of the same month.
    const first = new RegExp(`(\\d{1,2})\\.?${JOINED}$`, 'iu').exec(text.slice(Math.max(0, start - 14), start));
    const other = first && validDay(found.y, found.m, Number(first[1]));
    if (other) day(start - first[0].length, start - first[0].length + first[1].length, [{ ...other, m }], [other.d]);
  };
  each(new RegExp(`(\\d{1,2})(?:st|nd|rd|th|er|º|ª|\\.|-?го|-?е)?\\s{0,2}(?:de |of |di |ב)?(${names})(?![\\p{L}\\p{M}])(?:\\.?,?\\s{1,2}(?:de |del |do )?(\\d{4})(?!\\d))?`, 'giu'), (hit) => monthDay(hit.index, hit.index + hit[0].length, hit[2], hit[1], hit[3]));
  each(new RegExp(`(${names})\\.?\\s{1,2}(\\d{1,2})(?:st|nd|rd|th)?(?![\\d:.,]\\d|\\d|\\s?[%€$£])(?:,?\\s{1,2}(\\d{4})(?!\\d))?`, 'giu'), (hit) => {
    if (!/[\p{L}\p{M}\d]/u.test(text[hit.index - 1] ?? '')) monthDay(hit.index, hit.index + hit[0].length, hit[1], hit[2], hit[3]);
  });

  // Round the clock, then times of the day.
  each(/(?:24 ?\/ ?7|7 ?\/ ?24)(?![\d/])/g, (hit) => {
    const end = hit.index + hit[0].length;
    if (!free(hit.index, end) || /[\d/]/.test(text[hit.index - 1] ?? '')) return;
    always = true;
    add('number', hit.index, end, { values: [24, 7], counts: true });
  });
  const HALF = '(a\\.?m\\.?|p\\.?m\\.?|uhr)(?!\\p{L})';
  const halves = base === undefined || ['en', 'hi', 'ur', 'id', 'ar', 'he'].includes(base) ? HALF : '(uhr)(?!\\p{L})';
  each(new RegExp(`(\\d{1,2})[:：](\\d{2})(?![\\d:：])(?:\\s?${halves})?|(\\d{1,2})[:：](\\d{2})[:：]\\d{2}(?!\\d)|(\\d{1,2})(?:\\.(\\d{2}))?\\s?${halves}|(\\d{1,2})\\s?h\\s?(\\d{2})(?!\\d)`, 'giu'), (hit) => {
    const [, a, b, half, c, d, e, f, halfAlone, g, h] = hit;
    const [start, end] = [hit.index, hit.index + hit[0].length];
    if (!free(start, end) || /[\d.,:]/.test(text[start - 1] ?? '')) return;
    const [hour, minute] = [Number(a ?? c ?? e ?? g), Number(b ?? d ?? f ?? h ?? 0)];
    const clock = clockOf(hour, minute, half ?? halfAlone);
    numbers.push(hour, ...(minute ? [minute] : []));
    add('number', start, end, { values: [hour, minute], ...(clock ? { clock } : {}) });
    // "9 to 17 Uhr", "9-5pm"
    const first = new RegExp(`(\\d{1,2})${JOINED}$`, 'iu').exec(text.slice(Math.max(0, start - 10), start));
    const from = first && clockOf(Number(first[1]), 0);
    if (from && clock && free(start - first[0].length, start) && !/[\d.,:]/.test(text[start - first[0].length - 1] ?? '')) {
      numbers.push(Number(first[1]));
      add('number', start - first[0].length, start - first[0].length + first[1].length, { values: [Number(first[1])], clock: from });
    }
  });

  // Ids and codes, by the rule the message translation keeps them by.
  let from = 0;
  for (const part of protectText(source).parts) {
    const start = source.indexOf(part, from);
    if (start < 0) continue;
    from = start + part.length;
    const plain = latin(part);
    const after = /^\d+(?:[.,]\d+)?(\p{L}{1,5})$/u.exec(plain)?.[1];
    const unit = !!after && (UNITS.some(([, at]) => at.exec(after)?.[0].length === after.length) || !/\p{Lu}\p{Lu}/u.test(after));
    // A name with a capital inside ("WordPress") is kept as it is, and is no fact.
    const code = /^[#№]/.test(plain) || (/\p{L}/u.test(plain) && /^[\p{L}\d_/-]+$/u.test(plain) && (/[\d_]/.test(plain) || !/\p{Ll}/u.test(plain)) && !unit && !MONEY.some((m) => m.codes.length && m.at.exec(plain.replace(/\d/g, ''))?.[0].length === plain.replace(/\d/g, '').length));
    if (code && free(start, from)) add('code', start, from);
    else if (/\p{L}/u.test(plain) && /[^\p{L}\d\s]/u.test(plain) && !/^(?:[\d\p{Sc}+-]|\p{Lu}{2,4} ?\d)/u.test(plain) && free(start, from)) kept.push(part);
  }

  const spans: Array<{ start: number; end: number; values: number[]; digits?: string }> = [];
  each(new RegExp(NUM, 'g'), (hit) => {
    const start = hit.index;
    let end = start + hit[0].length;
    if (!free(start, end)) return;
    let values = readings(hit[0]);
    const space = /^ ?/.exec(text.slice(end))![0].length;
    let digits = /^\d+$/.test(hit[0]) ? hit[0] : undefined;
    for (const [word, times] of MULTIPLIER) {
      const more = word.exec(text.slice(end + space));
      if (!more || !wordEnds(text.slice(end + space), more[0].length) || (times === 1e3 && space === 0 && more[0] !== 'k' && more[0] !== 'K' && /[a-z]/i.test(more[0]))) continue;
      bare.set(start, values);
      values = values.map((v) => v * times);
      end += space + more[0].length;
      digits = undefined;
      break;
    }
    spans.push({ start, end, values, digits });
    numbers.push(...values);
  });
  if (loose) {
    const known = numberWords(base);
    const all = [...text.toLowerCase().replace(/[’']/g, 'ʼ').matchAll(/[\p{L}\p{M}ʼ-]+/gu)];
    for (let i = 0; i < all.length; i += 1) {
      for (const length of [3, 2, 1]) {
        const last = all[i + length - 1];
        if (!last) continue;
        const [start, end] = [all[i].index!, last.index! + last[0].length];
        if (end - start > 40) continue;
        const word = text.slice(start, end).toLowerCase().replace(/[’']/g, 'ʼ');
        const value = known.get(word);
        if (value === undefined || !free(start, end) || (word === 'on' && !TURKISH_UNIT.test(text.slice(end)))) continue;
        spans.push({ start, end, values: [value] });
        i += length - 1;
        break;
      }
    }
    spans.sort((a, b) => a.start - b.start);
  }

  const inLanguage = (languages?: readonly string[]) => !languages || !base || languages.includes(base);
  const duration = (values: number[], skipped: boolean) => (rest: string) => first(
    [...DURATIONS.map(([minutes, at]) => ({ minutes, at })),
      ...(skipped ? [] : NEAR_DURATIONS.filter((n) => inLanguage(n.in) && (!n.one || values.some((v) => v < 2))))],
    (d) => d.at.exec(rest)?.[0].length, rest,
  );
  const joined = new RegExp(`^${JOINED}$`, 'iu');
  let after: { kind: FactKind; more: (values: number[]) => Partial<ReadFact>; start: number } | null = null;
  for (let i = spans.length - 1; i >= 0; i -= 1) {
    const { start, end, values, digits } = spans[i];
    const rest = text.slice(end, end + 60);
    const before = text.slice(Math.max(0, start - 14), start).trimEnd();
    const written = loose && !/\d/.test(text.slice(start, end));
    // "2–3 days", "10 bis 20 €": the unit after the second is the first one's too.
    if (after && after.start > end && joined.test(text.slice(end, after.start))) {
      add(after.kind, start, end, after.more(values));
      after = { ...after, start };
      continue;
    }
    after = null;
    const behind = beside(rest, (r) => first(MONEY, (m) => m.at.exec(r)?.[0].length, r), loose);
    // "49 € 20 users": the sign belongs to the number before it.
    const money = behind ?? first(MONEY, (m) => { const sign = m.ends.exec(before); return sign && !/\d\s?$/.test(before.slice(0, sign.index + (/^[^\p{L}€$£¥₺₽₹₴₩₪﷼]/u.test(sign[0]) ? 1 : 0))) ? sign[0].length : 0; });
    if (money && !written) {
      const more = (v: number[]) => ({ values: v, money: [{ codes: money.value.codes, values: v.map((x) => x * money.value.factor) }] });
      after = { kind: 'money', more, start };
      add('money', start, behind ? end + behind.length : end, more(values));
      continue;
    }
    const percent = PERCENT.exec(rest.trimStart());
    if (!written && (percent || PERCENT_BEFORE.test(before))) {
      const more = (v: number[]) => ({ values: v });
      after = { kind: 'percent', more, start };
      add('percent', start, end, more(values));
      continue;
    }
    // 2026年 is a year.
    const date = values.some((v) => v >= 1900 && v < 2200 && Number.isInteger(v));
    const near = date ? null : beside(rest, duration(values, false), false);
    const time = near ?? (date ? null : beside(rest, duration(values, true), loose));
    if (time) {
      const more = (v: number[]) => ({ values: v, minutes: v.map((x) => x * time.value.minutes) });
      after = { kind: 'duration', more, start };
      add('duration', start, end + time.length, more(values));
      continue;
    }
    if (written) {
      spoken.push({ word: text.slice(start, end).toLowerCase(), value: values[0] });
      continue;
    }
    const space = /^ ?/.exec(rest)![0].length;
    const unit = NO_UNIT.test(rest.slice(space)) ? undefined : UNITS.find(([, at]) => at.test(rest.slice(space)));
    if (unit) {
      const more = (v: number[]) => ({ values: v, unit: unit[0] });
      after = { kind: 'number', more, start };
      add('number', start, end + space + unit[1].exec(rest.slice(space))![0].length, more(values));
      continue;
    }
    const long = digits ? digits.length >= 4 : values.every((v) => v >= 1000);
    const id = (digits?.length ?? 0) >= 3 && ID_WORD.test(text.slice(Math.max(0, start - 40), start));
    add('number', start, end, {
      values, ...(digits ? { digits } : {}), ...((long && !values.some(YEAR)) || id ? { held: true } : {}),
      ...(/^[ \t]?\p{L}{2}/u.test(rest) && !NOT_COUNTED.test(rest) ? { counts: true } : {}),
    });
  }
  facts.sort((a, b) => a.start - b.start);
  return { facts, numbers, always, spoken, bare, kept };
}

function first<T>(list: readonly T[], length: (item: T) => number | null | undefined, rest?: string): { value: T; length: number } | null {
  for (const value of list) {
    const n = length(value);
    if (n && (rest === undefined || wordEnds(rest, n))) return { value, length: n };
  }
  return null;
}

/** A sentence's last sign, or a bracket the link did not open, is not part of it. */
function linkEnd(link: string): string {
  let end = link.length;
  let unopened = link.split(')').length - link.split('(').length;
  for (; end > 0; end -= 1) {
    if (/[.,;:!?؟،؛'’”*_\]\\…。，、！？۔]/u.test(link[end - 1])) continue;
    if (link[end - 1] !== ')' || unopened <= 0) break;
    unopened -= 1;
  }
  return link.slice(0, end);
}

// ─── Whole links, addresses, numbers and codes ────────────────────────────

interface Address { scheme: string | null; host: string; path: string }
/** Host in small letters, the path letter by letter: "/Pricing" and "/pricing" are two pages. */
function addressOf(link: string): Address {
  const whole = linkEnd(link).replace(/&amp;/g, '&');
  const [, scheme, host, path] = /^(?:(https?):\/\/)?([^/?#]*)([^]*)$/i.exec(whole)!;
  let plain = path.replace(/\/$/, '');
  try { plain = decodeURI(plain); } catch { /* as it is written */ }
  return { scheme: scheme?.toLowerCase() ?? null, host: host.toLowerCase().replace(/^www\./, ''), path: plain };
}
const sameAddress = (a: Address, b: Address): boolean => a.host === b.host && (!a.path || a.path === b.path) && (!a.scheme || !b.scheme || a.scheme === b.scheme);
/** Before the first letter of another script: a Korean or Chinese word is written on to a link. */
const latinPart = (text: string): string => /^[\u0020-\u007e]*/.exec(text)![0];

/** Whether these are one phone number: a country's code counts when both have one. */
function samePhone(a: string, b: string): boolean {
  const read = (text: string) => {
    const digits = text.replace(/\(0\)/g, '').replace(/\D/g, '');
    const abroad = /^\s*\(?\+/.test(text) || digits.startsWith('00');
    return { abroad, digits: digits.replace(/^0+/, '') };
  };
  const [x, y] = [read(a), read(b)];
  if (x.abroad === y.abroad) return x.digits === y.digits;
  const [far, home] = x.abroad ? [x, y] : [y, x];
  return home.digits.length >= 6 && far.digits.endsWith(home.digits) && far.digits.length - home.digits.length <= 3;
}

const bankAccount = (text: string): string | null => (/^[A-Z]{2}\d{2}[A-Z0-9 ]{8,}$/.test(text) ? text.replace(/ /g, '') : null);

/** Whether the code stands in the text by itself: "SAVE1" is not in "SAVE15", nor "AB-1" in "AB-1-X2". */
function standsIn(text: string, code: string): boolean {
  const part = /[a-z0-9\u00c0-\u024f\u0400-\u04ff]/;
  for (let at = text.indexOf(code); at >= 0; at = text.indexOf(code, at + 1)) {
    const [before, behind] = [text.slice(Math.max(0, at - 12), at), text.slice(at + code.length, at + code.length + 12)];
    // "X200-Modell" is the code and a word.
    const goesOn = /^[_/-][a-z]*\d/.test(behind) || /\d[a-z]*[_/-]$/.test(before);
    if (!part.test(before.slice(-1)) && !part.test(behind[0] ?? '') && !goesOn) return true;
  }
  return false;
}
/** "SAVE15-Gutschein", "Modell-X200": the code without the word written on to it. */
function codeForms(code: string): string[] {
  const forms = [code, code.replace(/^[#№]\s?/, '')];
  const parts = code.split('-');
  const word = (part: string) => /^\p{L}+$/u.test(part) && /\p{Ll}{2}/u.test(part);
  while (parts.length > 1 && word(parts[parts.length - 1])) parts.pop();
  while (parts.length > 1 && word(parts[0])) parts.shift();
  return [...new Set([...forms, parts.join('-')])];
}

// ─── A price whose currency stands elsewhere ──────────────────────────────

const PRICE_WORD = /price|pricing|cost|fee|rate|amount|currency|preis|kosten|gebühr|prix|tarif|montant|devise|precio|importe|moneda|prezz|cost[io]|valuta|preço|valor|moeda|prijs|цен|стоим|валют|вартіст|цін|cena|ceny|koszt|walut|قیمت|هزینه|تعرفه|مبالغ|مبلغ|ارز|سعر|أسعار|عملة|fiyat|ücret|कीमत|मूल्य|قیمتیں|מחיר|harga|biaya|价|料金|価格|가격|요금/iu;
interface Declared { codes: readonly string[]; factor: number; start: number; end: number }

/** Where a text says which currency its bare numbers are in: "Price (EUR)" for its table, "all prices in Euro" for all of it. */
function declarations(text: string): Declared[] {
  const found: Declared[] = [];
  const plain = latin(text);
  let at = 0;
  for (const line of plain.split('\n')) {
    const from = at;
    at += line.length + 1;
    if (!PRICE_WORD.test(line)) continue;
    for (const word of line.matchAll(/[\p{L}\p{M}]+|[€$£¥₺₽₹₴₩₪﷼]/gu)) {
      const money = MONEY.find((m) => m.at.exec(word[0])?.[0].length === word[0].length);
      const around = `${line.slice(Math.max(0, word.index! - 3), word.index!)}|${line.slice(word.index! + word[0].length, word.index! + word[0].length + 3)}`;
      if (!money || /\d\s?\|/.test(around) || /\|\s?\d/.test(around)) continue;
      const table = /[|(\t"]/.test(line);
      const blank = plain.indexOf('\n\n', from);
      found.push({ codes: money.codes, factor: money.factor, start: table ? from : -1, end: table ? (blank < 0 ? plain.length : blank) : Infinity });
    }
  }
  return found;
}

// ─── The check ────────────────────────────────────────────────────────────

/** Function words before a unit that say no number: "per month", «هر ماه». */
const NO_COUNT = /^(?:per|each|every|the|this|that|last|next|of|in|by|and|or|to|for|within|a|an|business|working|calendar|all|same|pro|je|im|am|der|die|das|den|dem|und|oder|jeden|jede|jedes|par|le|la|les|de|du|des|un|une|et|ou|por|al|el|los|las|del|y|o|ogni|il|e|do|da|os|as|em|na|в|за|на|и|каждый|кожен|w|co|i|هر|در|این|آن|و|یا|از|به|تا|طی|ظرف|كل|في|her|bu|ve|bir|içinde|प्रति|हर|فی|ہر|per)$/iu;
/** "a fortnight" aside: "eleventy months" says a length this file does not read. */
function saysUnreadLength(texts: readonly string[], minutes: number): boolean {
  const at = DURATIONS.find(([m]) => m === minutes)?.[1];
  const known = numberWords();
  return !!at && texts.some((text) => [...latin(text).matchAll(/([\p{L}\p{M}]+)[ \u200c-]{1,2}([\p{L}\p{M}]+)/gu), ...latin(text).matchAll(/[\p{L}\p{M}]+[ \u200c-]{1,2}([\p{L}\p{M}]+)[ \u200c-]{1,2}([\p{L}\p{M}]+)/gu)]
    .some(([, before, unit]) => at.test(unit) && !NO_COUNT.test(before) && !known.has(before.toLowerCase()) && !BETWEEN.test(before) && !at.test(before)));
}

export interface AnswerSources {
  /** What the answer may state facts from: passages, live order data, the owner's instructions, the conversation. */
  sources: readonly string[];
  /** The visitor's message: what they wrote may be repeated, and counted with ("two of them"). */
  question: string;
  /** The language the answer is written in: which of its words are units. */
  language?: string;
}

export function checkAnswerFacts(answer: string, given: AnswerSources): AnswerFactCheck {
  const own = read(answer, { language: given.language });
  if (!own.facts.length) return { checked: 0, missing: [], unsure: [] };
  const all = [...given.sources, given.question].filter(Boolean);
  const reads = all.map((text) => read(text, { source: true }));
  const facts = reads.flatMap((r) => r.facts);
  const numbers = reads.flatMap((r) => r.numbers);
  const always = reads.some((r) => r.always);
  const texts = all.map(latin);
  const whole = texts.join('\n').toLowerCase();
  const digitRuns = new Set(whole.match(/\d+/g) ?? []);
  const of = (kind: FactKind) => facts.filter((f) => f.kind === kind);
  const links = of('link').map((f) => addressOf(f.text));
  const emails = new Set(of('email').flatMap((f) => [f.text.toLowerCase(), latinPart(f.text.toLowerCase())]));
  const domains = new Set([...emails].map((e) => e.split('@')[1]));
  const phones = [...of('phone').map((f) => latin(f.text)), ...texts.flatMap((t) => t.match(/\+?\(?\d[\d ()./-]{4,24}\d/g) ?? [])];
  const accounts = new Set(of('code').map((f) => bankAccount(f.text)).filter(Boolean));
  const prices = facts.flatMap((f) => f.money ?? []);
  const percents = of('percent').flatMap((f) => f.values ?? []);
  const durations = [...of('duration').flatMap((f) => f.minutes ?? []), ...(always ? [1440, 10080] : [])];
  const days = facts.flatMap((f) => f.days ?? []);
  const clocks = facts.flatMap((f) => f.clock ?? []);
  const plain = facts.filter((f) => f.kind === 'number' && !f.unit && !f.days && !f.clock);

  /** Bare numbers of a table or a text that says what currency they are in. */
  const listed: Amount[] = reads.flatMap((r, i) => declarations(all[i]).flatMap((d) => (d.start < 0 ? reads : [r]).flatMap((from) => from.facts
    .filter((f) => f.kind === 'number' && !f.unit && !f.days && !f.clock && !f.counts && (d.start < 0 || (f.start >= d.start && f.start < d.end)))
    .map((f) => ({ codes: d.codes, values: f.values!.map((v) => v * d.factor) })))));
  const priced = (amounts: readonly Amount[]): boolean => amounts.some((a) => [...prices, ...listed].some((p) => p.codes.some((c) => a.codes.includes(c)) && meets(a.values, p.values)));

  // What an amount was worked out from stands beside it: in its sentence, or the price in the one before.
  const ends = [...answer.matchAll(/[.!?؟](?=\s|$)|[。！？\n]/gu)].map((m) => m.index!);
  const sentence = (at: number) => ends.filter((end) => end < at).length;
  const shown = own.facts.flatMap((f) => (f.money ?? []).filter((a) => priced([a])).map((a) => ({ ...a, in: sentence(f.start) })));
  const counted = own.facts.filter((f) => (f.kind === 'number' && !f.unit && !f.days && !f.clock && !f.held) || (f.kind === 'duration' && f.minutes![0] / f.values![0] >= 43_200));
  const asked = read(given.question, { source: true }).facts.filter((f) => f.kind === 'number' && !f.unit && !f.days && !f.clock).flatMap((f) => f.values ?? []);
  const count = (n: number) => Number.isInteger(n) && n >= 2 && n <= 1000;
  const cents = (x: number) => Math.round(x * 100) / 100;
  /** 2 × 49.90 €, a sum, a difference, a share or a percentage off, when the answer shows what it was worked out from. */
  const worked = (fact: ReadFact): boolean => {
    const here = sentence(fact.start);
    const near = shown.filter((s) => here - s.in === 0 || here - s.in === 1 || (s.in - here === 1));
    const beside = counted.filter((f) => sentence(f.start) === here);
    const times = [...beside.flatMap((f) => f.values ?? []), ...asked].filter(count);
    const shares = PER.test(answer.slice(here ? ends[here - 1] : 0, ends[here] ?? answer.length)) ? [...beside.filter((f) => f.kind === 'number').flatMap((f) => f.values ?? []), ...asked].filter(count) : [];
    const off = own.facts.filter((f) => f.kind === 'percent' && sentence(f.start) === here).flatMap((f) => f.values ?? []).filter((p) => percents.some((q) => same(p, q)));
    return fact.money!.some((a) => near.some((s) => s.codes.some((c) => a.codes.includes(c)) && (
      s.values.some((v) => times.some((n) => meets(a.values, [v * n])) || shares.some((n) => meets(a.values.map(cents), [cents(v / n)])))
      || near.some((o) => o !== s && s.values.some((v) => o.values.some((w) => meets(a.values, [v + w, Math.abs(v - w)]))))
      || s.values.some((v) => off.some((p) => meets(a.values.map(cents), [cents(v * (1 - p / 100)), cents(v * p / 100)])))
    )));
  };

  /** A time of the sources; 'maybe' when they have only its hour ("open 9 to 5"). */
  const timeIn = (clock: readonly number[]): 'yes' | 'maybe' | 'no' => {
    if (clock.some((c) => clocks.includes(c)) || (always && clock.includes(0))) return 'yes';
    const hours = clock.filter((c) => c % 60 === 0).flatMap((c) => [c / 60, (c / 60 + 12) % 24 || 24]);
    return hours.some((h) => plain.some((f) => !f.counts && f.values!.includes(h))) ? 'maybe' : 'no';
  };

  const missing: AnswerFact[] = [];
  const unsure: AnswerFact[] = [];
  for (const fact of own.facts) {
    const { kind, text, start, end } = fact;
    const said = { kind, text, start, end };
    const written = latin(text);
    let verdict: 'ok' | 'unsure' | 'missing' = 'ok';
    const hold = (ok: boolean) => { verdict = ok ? 'ok' : 'missing'; };
    if (kind === 'link') {
      const known = (link: string) => { const a = addressOf(link); return links.some((l) => sameAddress(a, l)) || (!a.path && domains.has(a.host)); };
      hold(known(text) || (latinPart(text) !== text && latinPart(text).length > 5 && known(latinPart(text))));
    } else if (kind === 'email') hold(emails.has(text.toLowerCase()) || emails.has(latinPart(text.toLowerCase())));
    else if (kind === 'code') {
      const account = bankAccount(text);
      hold(account ? accounts.has(account) : codeForms(written).some((form) => (/^\d+$/.test(form) ? digitRuns.has(form) : standsIn(whole, form.toLowerCase()))));
    } else if (kind === 'phone') hold(phones.some((p) => samePhone(written, p)));
    else if (kind === 'money') hold(priced(fact.money!) || worked(fact));
    else if (kind === 'percent') hold(meets(fact.values!, percents));
    else if (kind === 'duration') {
      const unit = fact.minutes![0] / fact.values![0];
      // "bis 18 h": an hour of the day.
      const hour = unit === 60 && fact.values!.some((v) => v <= 24) ? timeIn(clockOf(fact.values![0], 0) ?? []) : 'no';
      if (!meets(fact.minutes!, durations) && hour !== 'yes') {
        // The sources may say it in words this file does not read ("a fortnight"): then it is not known to be wrong.
        const inWords = !durations.length && DURATIONS.some(([minutes, at]) => same(minutes, unit) && hasWord(all, at));
        verdict = hour === 'maybe' || inWords || saysUnreadLength(all, unit) ? 'unsure' : 'missing';
      }
    } else if (fact.days) hold(fact.days.some((d) => days.some((s) => sameDay(d, s))));
    else if (fact.clock) verdict = ({ yes: 'ok', maybe: clocks.length ? 'unsure' : 'ok', no: 'missing' } as const)[timeIn(fact.clock)];
    else if (fact.unit) {
      const inUnit = facts.filter((f) => f.unit === fact.unit).flatMap((f) => f.values!);
      hold(meets(fact.values!, inUnit.length ? inUnit : numbers));
    } else if (fact.held) {
      const { digits } = fact;
      hold(digits ? digitRuns.has(digits) || (!digits.startsWith('0') && digits.length <= 15 && meets(fact.values!, numbers)) : meets(fact.values!, numbers));
    } else if (!(always && fact.counts && fact.values!.includes(24)) && !fact.values!.every((v) => v <= 12) && !meets(fact.values!, numbers)) verdict = 'unsure';
    if (verdict === 'missing') missing.push(said);
    else if (verdict === 'unsure') unsure.push(said);
  }
  return { checked: own.facts.length, missing, unsure };
}

/** Whether one of a unit's words stands anywhere in the texts. */
function hasWord(texts: readonly string[], at: RegExp): boolean {
  return texts.some((text) => (latin(text).match(/[\p{L}€$£₺₽₴₹¥₩₪﷼]+/gu) ?? []).some((word) => at.test(word)));
}

/**
 * The answer without the sentences that state something the sources do not
 * have, or null when too little is left to be an answer. A list item goes
 * whole.
 */
export function withoutFacts(answer: string, missing: readonly Pick<AnswerFact, 'start' | 'end'>[], language: string): string | null {
  if (!missing.length) return answer;
  const segmenter = new Intl.Segmenter(language, { granularity: 'sentence' });
  const hit = (start: number, end: number) => missing.some((m) => m.start < end && m.end > start);
  let at = 0;
  const lines = answer.split('\n').map((line) => {
    const from = at;
    at += line.length + 1;
    if (!hit(from, from + line.length)) return line;
    if (/^\s*(?:[-*•]|\d{1,2}[.)])\s/u.test(line)) return null;
    const kept = [...segmenter.segment(line)].filter((s) => !hit(from + s.index, from + s.index + s.segment.length)).map((s) => s.segment).join('').trim();
    return kept || null;
  }).filter((line): line is string => line !== null);
  const text = lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return (text.match(/\p{L}/gu) ?? []).length >= 12 && !/[:：]$/u.test(text) ? text : null;
}

/** For a translation held against its original (server/services/contentTranslation/facts.ts). */
export { addressOf, codeForms, latin, meets, monthNames, read as readFacts, sameDay, samePhone, standsIn, type ReadFact };
