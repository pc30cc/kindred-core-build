/**
 * AI Agent — what a reply says was done, and may only say when it was.
 *
 * Two kinds. A completed action («با برچسب فوری علامت زدم», "I've added…") is
 * untrue beside an action the server did not take; without one it may well be
 * a fact of the turn («سفارش شما ثبت شد»), so the pipeline asks for it only
 * then. A visitor on the way to a person ("I'm connecting you now", «موضوع را
 * به همکاران ارجاع کردم») is untrue whenever no handoff was made, whatever the
 * reply proposed: nobody was told, and the visitor waits.
 */

/**
 * «اگر بخواهید شما را وصل می‌کنم», «شما را وصل می‌کنم، موافقید؟», «بعد از اینکه گفتگو به
 * اپراتور منتقل شد»: an offer or a condition, which stays true when nothing was done.
 */
const OFFER = /(?:^|[\s،,])(?:اگر|اگه|در صورت|وقتی|هر وقت|(?:زمانی|هنگامی)[\s\u200c]که|به محض|(?:بعد|پس) از (?:این|آن)[\s\u200c]?که|if|(?:once|after|when|as soon as) you|[iİ]sterseniz|dilerseniz|eğer)(?=[\s,،])|[?؟][\s"'»”)]*$/i;

const DONE = [
  /\bi(?:['’]ve| have) (?:marked|tagged|escalated|flagged|created|assigned|added)/i,
  /(?:marked|escalated) (?:this|it) as (?:urgent|high)/i,
  /connecting you (?:now|to)/i,
  // What the assistant says it did itself («ارجاع دادم»), not a fact it repeats («سفارش شما ثبت شد»).
  /(?:علامت|برچسب|ثبت|ارجاع|منتقل|وصل)(?:تان|تون)? (?:زدم|کردم|دادم|می[\s\u200c]?(?:زنم|کنم|دهم|دم))/,
];

/** The assistant hands the visitor, or their matter, over: said as done or under way, not asked. */
const HANDS_OVER = [
  /(?:^\s*(?!.*\b(?:is|takes?|needs?|requires?|means|works?)\b)|,\s*|\b(?:i['’]?m|i am|we['’]?re|we are|now|just)\s+)(?:connecting|transferring|handing|passing|forwarding|referring|escalating|putting) (?:you|this|it|the (?:chat|conversation|matter|issue|case|request)|your (?:chat|conversation|matter|issue|case|request|question|message))\b/i,
  /\bi(?:['’]ve| have|['’]ll| will)?(?: now| just| already| also)* (?:passed|forwarded|handed|transferred|referred|escalated|connected) (?:you|this|it|the (?:chat|conversation|matter|issue|case|request)|your (?:chat|conversation|matter|issue|case|request|question|message))\b/i,
  /\bi(?:['’]ll| will)(?: now| just| also)* (?:connect you|put you|(?:pass|forward|hand|transfer|refer|escalate) (?:you|this|it|the (?:chat|conversation|matter|issue|case|request)|your (?:chat|conversation|matter|issue|case|request|question|message)))\b/i,
  /\bi(?:['’]ve| have|['’]ll| will)(?: now| just| already| also)* (?:notify|notified|inform|informed|alert|alerted|let) (?:a|an|the|our|my|one of (?:our|my))\b/i,
  /(?:ارجاع|منتقل|وصل|متصل)(?:\u200c?(?:تان|تون))? (?:کرد(?:م|یم)|داد(?:م|یم)|می[\s\u200c]?(?:کن(?:م|یم)|ده(?:م|یم)|دم|دیم)|خواه(?:م|یم) (?:کرد|داد))/,
  /به [^.!?؟\n]{0,20}(?:همکار|کارشناس|اپراتور|پشتیبان|مسئول|تیم|واحد|بخش)[^.!?؟\n]{0,30}(?:اطلاع|خبر) (?:داد(?:م|یم)|می[\s\u200c]?(?:ده(?:م|یم)|دم|دیم)|خواه(?:م|یم) داد)/,
  // …or that this conversation was passed on («گفتگو به پشتیبانی ارجاع شد»).
  /(?:گفتگو|گفت[\s\u200c]?و[\s\u200c]?گو|چت|مکالمه)[^.!?؟\n]{0,40}(?:ارجاع|منتقل|وصل|متصل)(?: داده)? شد(?!ن)/,
  /(?:bağl(?:ıyor|adı|ayaca)|aktar(?:ıyor|dı|aca)|yönlendir(?:iyor|di|ece)|ilet(?:iyor|ti|ece))(?:u[mz]|[ğk]?[ıi]?[mzk])(?!\p{L})/iu,
];
/** …without saying to whom: only a person can be meant. */
const TO_NOBODY_ELSE = /\byou (?:now|over|through|right away)\b|escalat|\bsizi (?:hemen |şimdi )?bağl/i;
const TO_NOBODY_ELSE_FA = /ارجاع|وصل|متصل|گفتگو|گفت[\s\u200c]?و[\s\u200c]?گو|چت|مکالمه/;
/** «سایت شما را به گوگل وصل می‌کنیم» says to whom. */
const RECEIVER_FA = /(?<!\p{L})به (?!زودی|سرعت|محض)/u;
/** «دامنه شما را وصل می‌کنیم»: something of the visitor's, not the visitor («الان شما را وصل می‌کنم»). */
const THING_CONNECTED_FA = /(?<!\p{L})(?!(?:من|ما|و|الان|الآن|حالا|(?:هم\u200c?)?اکنون|همینک|زودی|سرعت|سپس|پس|دیگر|دیگه|لحظه|لطفا|بله|سلام|حتما|فورا|بلافاصله) )[\p{L}\u200c]+ شما ?(?:را|رو) .*(?:وصل|متصل)/u;
const PERSON = /\b(?:agent|colleague|co-?worker|teammate|human|person|someone|somebody|specialist|expert|operator|representative|advisor|manager)s?\b|همکار|کارشناس|اپراتور|مشاور|مسئول|temsilci|ekib?p?imiz|uzman|yetkili|arkadaş|operatör/i;
const TEAM = /\b(?:team|support|staff|sales|department)\b|(?<!نسخه[\u200c ]?ی?[\u200c ]?)پشتیبان(?![\s\u200c]?گیری)|تیم|(?:واحد|بخش)(?! ?تنظیمات)|destek|ekip|ekib/i;
/** «شما را به صفحهٔ پشتیبانی منتقل می‌کنم» leads to a page, not to a person. */
const PLACE = /\b(?:page|link|article|guide|docs?|documentation|form)\b|https?:|صفحه|لینک|درگاه|مقاله|راهنما|sayfa|bağlantı|makale|formu/i;

const sentencesOf = (text: string) => text.split(/(?<=[.!?؟])(?=\s)|(?<=\n)/);

/** Does this sentence say that the visitor is on the way to a person? */
function promisesPerson(sentence: string): boolean {
  if (OFFER.test(sentence) || !HANDS_OVER.some((re) => re.test(sentence))) return false;
  if (PERSON.test(sentence)) return true;
  if (PLACE.test(sentence)) return false;
  return TEAM.test(sentence) || TO_NOBODY_ELSE.test(sentence)
    || (TO_NOBODY_ELSE_FA.test(sentence) && !RECEIVER_FA.test(sentence) && !THING_CONNECTED_FA.test(sentence));
}

function saysDone(sentence: string): boolean {
  return promisesPerson(sentence) || (!OFFER.test(sentence) && DONE.some((re) => re.test(sentence)));
}

export function containsCompletionClaim(text: string): boolean {
  return sentencesOf(String(text || '')).some(saysDone);
}

/** Line by line, so a list keeps its lines; only the untrue sentence goes. */
function withoutSentences(text: string, untrue: (sentence: string) => boolean, fallback: string): string {
  if (!sentencesOf(text).some(untrue)) return text;
  const lines = text.split('\n').map((line) => {
    const sentences = sentencesOf(line);
    if (!sentences.some(untrue)) return line;
    const kept = sentences.filter((s) => !untrue(s)).join('').trim();
    // «1.» or «- » alone is what was left of a list line.
    return /\p{L}/u.test(kept) ? kept : null;
  });
  return lines.filter((line) => line !== null).join('\n').trim() || fallback;
}

/**
 * The reply without what is not so. `fallback` stands in for a reply that said
 * nothing else; never the reply itself.
 */
export function stripUnverifiedClaims(
  text: string,
  fallback: string,
  turn: {
    /** An action was proposed and none was taken. */
    actionNotDone: boolean;
    /** This turn handed the chat over, or it waits for the team already. */
    handedOver: boolean;
  } = { actionNotDone: true, handedOver: false },
): string {
  return withoutSentences(
    String(text || ''),
    (s) => (promisesPerson(s) ? !turn.handedOver : turn.actionNotDone && saysDone(s)),
    fallback,
  );
}
