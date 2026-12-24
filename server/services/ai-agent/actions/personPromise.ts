/**
 * AI Agent — does a sentence say that this visitor is on the way to a person?
 *
 * Read on every reply. How the business works («کالا را به واحد فنی ارجاع می‌دهیم»,
 * "we pass wholesale orders on to our sales team", «Siparişleri ekibimize
 * iletiyoruz») is true whoever answers, and so is an offer or a condition; only
 * the visitor or this chat, handed to a person, is a promise. In doubt a
 * sentence is no promise: a true answer cut costs more than a vague one kept.
 *
 * Persian and Turkish say both with the same plural verb («می‌دهیم», "-iyoruz"),
 * so there the object decides: the visitor or the chat, or a thing.
 */

/** One yeh and kaf, a space for the half-space, no vowel marks or markdown: what the patterns read. */
export const folded = (sentence: string): string => sentence
  .replace(/[يى]/g, 'ی').replace(/ك/g, 'ک').replace(/ۀ/g, 'ه').replace(/İ/g, 'i')
  .replace(/[\u064B-\u0655*_`]/g, '')
  .replace(/[\u200c\s]+/g, ' ');

/**
 * «اگر بخواهید شما را وصل می‌کنم», «شما را وصل می‌کنم، موافقید؟», «بعد از اینکه گفتگو به
 * اپراتور منتقل شد»: an offer or a condition, which stays true when nothing was done.
 */
const OFFER = new RegExp([
  '(?<!\\p{L})(?:اگر|اگه|در صورتی?|در غیر این ?صورت|وگرنه|و ?الا|چنانچه|هرگاه|وقتی|هر (?:وقت|زمان)|(?:زمانی|هنگامی|در صورتی) ?که|به محض|(?:بعد|پس) از (?:این|آن) ?که)(?!\\p{L})',
  '\\b(?:if|otherwise|unless|whenever|(?<!at )once(?! again| more)|(?:after|when|as soon as) (?:you|your|it)|should you|in case (?:you|it|this|that|the))\\b',
  '(?<!\\p{L})(?:eğer|aksi (?:halde|takdirde)|(?:durum|hal)[ıiu]nd[ae]|\\p{L}+[dt][ıiuü]ğ[ıiuü]n[ıiuü]zd[ae])(?!\\p{L})',
  // «isterseniz», «yazarsanız», «gerekirse», «çözülmezse», «varsa»
  '(?<!\\p{L})(?:var|yok|değil|\\p{L}{2,}(?:[aeıiuü]r|m[ae]z|[dt][ıiuü]y))s[ae](?:n[ıi]z|n|m|k)?(?!\\p{L})',
  '[?؟][\\s"\'»”)]*$',
].join('|'), 'iu');

/** «شماره را بفرستید، وصلتان می‌کنم», "say so and I'll …": what comes before the verb asks the visitor first. */
const ASKED_FIRST = new RegExp([
  '(?<!\\p{L})(?:(?:بگوی|بگ|بنویس|بفرست)(?:ید|ین)|(?<!اجازه )بد(?:ه?ید|هین)|(?:وارد|اعلام|ثبت|تایید|تأیید|انتخاب|کلیک|ارسال|درج|پر) (?:کن(?:ید|ین)|بفرمایید|نمایید)|کافی ?(?:است|ست|ه))(?!\\p{L})',
  '(?:^|[,;:—–]|\\b(?:just|please|simply|or)) ?(?:say|tell me|let me know|type|reply|write|send|share|give me your|provide|confirm)\\b.*(?:,|\\b(?:and|then|so)) ?$',
  '(?<!\\p{L})(?:yaz|gönder|paylaş|söyley|belirt|bildir|doldur|tıklay|seç|gir|ilet)[ıiuü]n(?:[ıiuü]z)?(?!\\p{L})',
].join('|'), 'iu');

/** With the plural verb of a business: what it does each time, or after something. */
const EACH_TIME = new RegExp([
  '(?<!\\p{L})(?:(?:بعد|پس) از (?!ظهر|چند|یک|لحظ|دقیقه)|هنگام |(?<!به )موقع |معمولا|همیشه|اغلب|روزانه|هر (?:روز|هفته|ماه|صبح|شب|بار) |در (?:این|چنین) (?:موارد|مواقع|شرایط)|برای \\p{L}+ های?(?!\\p{L}))',
  '(?<!\\p{L})(?:genel(?:likle|de)|normalde|her (?:zaman|gün|sabah|akşam|hafta|ay)|\\p{L}+[dt][ae]n sonra|(?!yeterince|boyunca)\\p{L}{2,}[ıiuü]nc[ae]|\\p{L}+l[ae]rd[ae])(?!\\p{L})',
].join('|'), 'iu');

/** «شما را به صفحهٔ پشتیبانی منتقل می‌کنم» leads to a page, not to a person. */
const PLACE = /\b(?:page|link|article|guide|docs?|documentation|form)\b|https?:|صفحه|لینک|درگاه|مقاله|راهنما|sayfa|bağlantı|makale|formu/i;

// ─── English ─────────────────────────────────────────────────────────────

const THIS_CHAT = 'this|it|the (?:chat|conversation|matter|issue|case|request)|your (?:chat|conversation|matter|issue|case|request|question|message)';
/** "I'll forward you the guide" gives the visitor something. */
const YOU_OR_THIS_CHAT = `(?:you(?! (?:the|an?|our|your|some|this|these)\\b)|${THIS_CHAT})\\b`;
const MEANWHILE = '(?: now| just| already| also)*';
const HANDS_OVER_EN = [
  new RegExp(`${[
    // "Connecting you now.", but not "Connecting it to your inbox takes two minutes."
    '(?:^ ?(?!.*\\b(?:is|takes?|needs?|requires?|means|works?)\\b)',
    // "Sure, connecting you", but not "We collect the device, passing it to our repair team."
    '(?<!^ ?(?:we|they|he|she|it|you|the|our|your|an?|each|every|all|any|once|after|when)\\b.*), ?',
    `\\b(?:i['’]?m|i am|we['’]?re|we are)${MEANWHILE} `,
    '(?<!\\b(?:is|are) )\\b(?:now|just) )',
  ].join('|')}(?:putting you\\b|(?:connecting|transferring|handing|passing|forwarding|referring|escalating) ${YOU_OR_THIS_CHAT})`, 'i'),
  new RegExp(`\\b(?:i(?:['’]ll| will|['’]?m going to| am going to)|let me)${MEANWHILE} (?:(?:connect|put) you\\b|(?:pass|forward|hand|transfer|refer|escalate) ${YOU_OR_THIS_CHAT})`, 'i'),
  new RegExp(`\\bi(?:['’]ve| have)?${MEANWHILE} (?:passed|forwarded|handed|transferred|referred|escalated|connected) ${YOU_OR_THIS_CHAT}`, 'i'),
  new RegExp(`\\bi(?:['’]ve| have|['’]ll| will)${MEANWHILE} (?:notify|notified|inform|informed|alert|alerted|let) (?:a|an|the|our|my|one of (?:our|my))\\b`, 'i'),
];
const PAST_EN = /(?:['’]ve| have|ed)\b/i;
/** "When the parcel arrives, I'll …", but not "After reading your message, I'm …". */
const FIRST_SOMETHING_EN = /^\W*(?:once|when|as soon as|after(?! \w+ing\b))\b/i;

const PERSON_EN = /\b(?:agent|colleague|co-?worker|teammate|human|person|someone|somebody|specialist|expert|operator|representative|advisor|manager)s?\b/i;
const TEAM_EN = /\b(?:team|support|staff|sales|department)\b/i;
/** …without saying to whom: only a person can be meant. */
const TO_NOBODY_ELSE_EN = /\byou (?:now|over|through|right away)\b|escalat/i;
/** The people of a customer whose tool this is, not of the business that answers. */
const VISITORS_OWN_EN = /\byour (?:(?:own|support|sales) )*(?:team|staff|agents|operators|colleagues)\b/gi;

function promisesInEnglish(sentence: string): boolean {
  const handsOver = HANDS_OVER_EN.some((re) => {
    const verb = re.exec(sentence);
    if (!verb) return false;
    return PAST_EN.test(verb[0])
      || !(FIRST_SOMETHING_EN.test(sentence) || ASKED_FIRST.test(sentence.slice(0, verb.index)));
  });
  if (!handsOver) return false;
  const whom = sentence.replace(VISITORS_OWN_EN, '');
  if (PERSON_EN.test(whom)) return true;
  return !PLACE.test(sentence) && (TEAM_EN.test(whom) || TO_NOBODY_ELSE_EN.test(whom));
}

// ─── Persian ─────────────────────────────────────────────────────────────

/** `whom`: the visitor, on the word itself («وصلتون می‌کنم»); `ours`: the plural of a business's ways. */
const HANDS_OVER_FA = new RegExp(
  '(?<!\\p{L})(?:'
  + '(?<way>ارجاع|منتقل|وصل|متصل|اطلاع|خبر) ?(?:(?<whom>تان|تون)|ش)? '
  + '(?:(?<ours>می ?(?:کنیم|دهیم|دیم)|خواهیم (?:کرد|داد))|(?<past>(?:کرد|داد)(?:(?<oursDone>یم|ه ?ایم)|م|ه ?ام))|می ?(?:کنم|دهم|دم)|خواهم (?:کرد|داد))'
  + '|می ?فرست(?:م|(?<oursSend>یم)) ?(?<whomSent>تان|تون)'
  + ')(?!\\p{L})', 'gu');
const CHAT_FA = '(?:گفت ?و? ?گوی?|چت|مکالمه ?ی?|موضوع|مس[ئأا]له)';
/** …or that this conversation was passed on («گفتگو به پشتیبانی ارجاع شد»). */
const PASSED_ON_FA = new RegExp(`(?<!\\p{L})${CHAT_FA}(?! ?ها)[^.!?؟]{0,40}(?:ارجاع|منتقل|وصل|متصل)(?: داده)? شد(?!ن)`, 'u');

/** The object of the verb, by its «را»: the visitor or this chat, and nothing before it that makes it another thing. */
const VISITOR_OR_CHAT_FA = new RegExp(
  '(?:^|[^\\p{L}\\p{N} ]|(?<!\\p{L})(?:من|ما|و|هم|نیز|تا|الان|الآن|حالا|(?:هم ?)?اکنون|همینک|زودی|سرعت|سپس|پس|بعد|دیگر|دیگه|لحظه|حاضر|ظهر|صبح|عصر|امروز|فردا|لطفا|بله|باشه|چشم|خب|سلام|حتما|فورا|سریعا?|مستقیما?|بلافاصله|ادامه|کار|بیشتر|بهتر|(?:سریع|دقیق|زود|کامل) ?تر)) ?'
  + `(?:شما|خودتان|خودتون|(?:(?:این|همین) )?${CHAT_FA}(?: ?(?:شما|تان|تون|مان|مون))?`
  + '|(?:این|همین) (?:مشکل|مورد|پیام|درخواست|س[ؤو]ال|پرسش|شکایت)|(?:مشکل|مورد|پیام|درخواست|س[ؤو]ال|پرسش|شکایت) ?(?:شما|تان|تون)'
  + '|این|آن|اون)$', 'u');

const PEOPLE_FA = '(?:همکار|کارشناس|اپراتور|مشاور|مس[ئوؤ]ول|نماینده|(?<!نسخه ?ی? ?)پشتیبان(?! ?گیری))';
const TEAM_FA = '(?:تیم|واحد|بخش(?! (?:تنظیمات|حساب|پروفایل|محصول|دانلود|س[ؤو]ال|پرسش|وبلاگ|راهنما|قیمت|تعرفه)))';
/** «اپراتورهای شما», «تیم پشتیبانی شما»: the people of a customer whose tool this is. */
const NOT_VISITORS_OWN_FA = '(?!(?:ان|ها|های|ی|ای)*(?: (?:پشتیبانی|فروش|فنی))? ?(?:شما|تان|تون|خودتان|خودتون)(?!\\p{L})(?! (?:را|رو)(?!\\p{L})))';
const TO_FA = '(?<!\\p{L})(?:به|پیش|نزد) (?:(?!(?:را|رو|شما|که|و|می) )\\p{L}+ ){0,4}?';
const TO_PEOPLE_FA = new RegExp(`${TO_FA}${PEOPLE_FA}${NOT_VISITORS_OWN_FA}`, 'u');
const TO_TEAM_FA = new RegExp(`${TO_FA}${TEAM_FA}${NOT_VISITORS_OWN_FA}`, 'u');
/** «سایت شما را به گوگل وصل می‌کنیم» says to what. */
const TO_SOMETHING_FA = /(?<!\p{L})به (?!(?:زودی|سرعت|محض|دلیل|خاطر|علت|صورت|طور|راحتی|عنوان)(?!\p{L}))/u;

function promisesInPersian(sentence: string): boolean {
  const toPeople = TO_PEOPLE_FA.test(sentence);
  const toPerson = toPeople || (TO_TEAM_FA.test(sentence) && !PLACE.test(sentence));
  const toSomething = !toPerson && TO_SOMETHING_FA.test(sentence);
  if (PASSED_ON_FA.test(sentence) && !toSomething) return true;
  return [...sentence.matchAll(HANDS_OVER_FA)].some((verb) => {
    const { way, whom, whomSent, ours, oursSend, past, oursDone } = verb.groups ?? {};
    const before = sentence.slice(0, verb.index);
    if (toSomething || (!past && ASKED_FIRST.test(before))) return false;
    const object = whom || whomSent ? 'شما' : objectInPersian(before);
    const visitorOrChat = object !== null && VISITOR_OR_CHAT_FA.test(object);
    const tells = way === 'اطلاع' || way === 'خبر';
    if (ours || oursSend) {
      if (EACH_TIME.test(before)) return false;
      // «به همکاران اطلاع می‌دهیم» names no object, and only a person can be told about this chat.
      return object === null ? toPeople : visitorOrChat && (toPerson || !tells);
    }
    if (toPerson) {
      // «انبار را به ساختمان واحد فروش منتقل کردیم» tells of the business itself.
      return !(oursDone && way === 'منتقل' && object !== null && !visitorOrChat && !/شما|تان|تون/u.test(object));
    }
    // To nobody else: «الان وصل می‌کنم», «موضوع را ارجاع دادم», but not «دامنه شما را وصل می‌کنم».
    return !tells && (visitorOrChat || way === 'ارجاع' || (object === null && way !== 'منتقل'));
  });
}

/**
 * What stands before the last «را» («شمارو» too), or null when none is named. «دستگاه را
 * می‌گیریم و آن را …»: a word that only points back means what was named before it.
 */
function objectInPersian(before: string): string | null {
  const marks = [...before.matchAll(/(?<back>(?<!\p{L})(?:این|آن|اون))? (?:را|رو)(?!\p{L})|(?<=شما)رو(?!\p{L})/gu)];
  const mark = marks.filter((m) => !m.groups?.back).pop() ?? marks.pop();
  return mark ? before.slice(0, mark.index + (mark.groups?.back?.length ?? 0)) : null;
}

// ─── Turkish ─────────────────────────────────────────────────────────────

const HANDS_OVER_TR = /(?<!\p{L})(?:(?<ours>(?:bağlıyor|aktarıyor|yönlendiriyor|iletiyor)uz|(?:bağlayaca|aktaraca|yönlendirece|iletece)ğ[ıi]z)|(?:bağlıyor|aktarıyor|yönlendiriyor|iletiyor)um|(?:bağlayaca|aktaraca|yönlendirece|iletece)ğ[ıi]m|(?<past>(?:bağladı|aktardı|yönlendirdi|iletti)[mk]))(?!\p{L})/giu;
const VISITOR_OR_CHAT_TR = new RegExp(
  '(?<!\\p{L})sizi(?! aray)(?!\\p{L})'
  + '|(?:^|[^\\p{L} ]|(?<!\\p{L})(?:ben|biz|bu|şu|ve|de|da|hemen|şimdi|ayrıca|önce|sonra|için|olarak|tamam|peki|elbette|tabii|lütfen)) ?'
  + '(?:sohbet(?:i|inizi)|görüşme(?:yi|nizi)|konuşma(?:yı|nızı)|yazışma(?:yı|nızı)|konu(?:yu|nuzu)|(?:talep|taleb|istek|isteğ|mesaj|soru|sorun|şikayet)[ıiuü]n[ıiuü]z[ıiuü])(?!\\p{L})', 'iu');
/** A word in the accusative («ürünü», «siparişleri», «cihazınızı»), or a next step with what was named before («…, sonra depoya iletiyoruz»). */
const OTHER_OBJECT_TR = /(?<!\p{L})(?:(?!(?:bunu|onu|ilgili|yetkili|şimdi|müşteri|yeni|acil|iyi|kendi|teknik|hızlı|canlı)(?!\p{L}))\p{L}{2,}[ıiuü]|sonra|ardından)(?!\p{L})/iu;
/** The person or team in the dative («temsilciye», «ekibimize»), but not the visitor's own («operatörlerinize»). */
const dativeTr = (words: string) => new RegExp(`(?<!\\p{L})(?:${words})\\p{L}*(?<![dtl]|n[ıiuü]z)[ae](?!\\p{L})`, 'iu');
const TO_PERSON_TR = dativeTr('temsilci|uzman|yetkili|arkadaş|operatör|danışman|birin|ekib|ekip(?!man)|yönetici');
const TO_TEAM_TR = dativeTr('deste[kğ]|birim|departman|(?:destek|müşteri|çağrı) (?:hatt|hizmet|birim|merkez)');
const SIZI_TO_NOBODY_ELSE_TR = /(?<!\p{L})sizi (?:(?:hemen|şimdi|birazdan|derhal) )*$/iu;

function promisesInTurkish(sentence: string): boolean {
  const toPerson = TO_PERSON_TR.test(sentence) || (TO_TEAM_TR.test(sentence) && !PLACE.test(sentence));
  return [...sentence.matchAll(HANDS_OVER_TR)].some((verb) => {
    const before = sentence.slice(0, verb.index);
    if (!verb.groups?.past && ASKED_FIRST.test(before)) return false;
    const clause = before.split(/[,;:.—–]/).pop() ?? '';
    if (verb.groups?.ours) {
      if (EACH_TIME.test(before)) return false;
      if (!VISITOR_OR_CHAT_TR.test(clause) && OTHER_OBJECT_TR.test(clause)) return false;
    }
    return toPerson || SIZI_TO_NOBODY_ELSE_TR.test(before);
  });
}

/** `sentence` as `folded` gives it. */
export function promisesPerson(sentence: string): boolean {
  if (OFFER.test(sentence)) return false;
  return promisesInEnglish(sentence) || promisesInPersian(sentence) || promisesInTurkish(sentence);
}

export const isOffer = (sentence: string): boolean => OFFER.test(sentence);
