/**
 * AI Agent — "I am connecting you to a colleague" in the visitor languages
 * personPromise.ts does not read (it knows English, Persian and Turkish). Asked
 * only of an answer in one of them, while the AI answers in every visitor
 * language (docs/visitor-widget/P2E.md §5), and only when nobody was given the
 * chat: such a sentence is then not so, and does not go out.
 *
 * The common forms: the assistant (or "we") connects, forwards or has forwarded
 * the visitor or their request, or "you are being connected". An offer, a
 * condition and a question stay ("Soll ich Sie verbinden?"), and so does what
 * the business does with a parcel. Beside this list the model reports the
 * promise itself (`promises_person`, aiControl.ts).
 */

interface Promise { says: RegExp; offer: RegExp }
const words = (source: string) => new RegExp(`(?:^|[^\\p{L}\\p{M}])(?:${source})(?![\\p{L}\\p{M}])`, 'iu');
const of = (says: string[], offer: string, dense = false): Promise => ({
  says: dense ? new RegExp(says.join('|'), 'iu') : words(says.join('|')),
  offer: dense ? new RegExp(offer, 'iu') : words(offer),
});
const gap = (n: number) => `(?:[^\\s.!?]+ ){0,${n}}`;

const PROMISES: Record<string, Promise> = {
  de: of([
    `(?:ich|wir) (?:verbinde|verbinden|stelle|stellen) (?:sie|dich|euch)(?: ${gap(8)}(?:durch|weiter|verbunden))?`, `(?:verbinde|verbinden) (?:ich|wir) (?:sie|dich|euch)`,
    `(?:ich|wir) (?:leite|leiten|gebe|geben|übergebe|übergeben|reiche) (?:sie|dich|(?:das|dies|es)(?= (?:an|jetzt|gleich|sofort|direkt|weiter))|ihre? \\p{L}+|deine? \\p{L}+|den chat|das gespräch|die anfrage)(?=.*(?:mitarbeit|kolleg|team|support|weiter|mensch|kundenservice))`,
    `(?:ich|wir) (?:habe|haben) (?:sie|dich|(?:das|dies|es)(?= (?:an|jetzt|bereits|schon|direkt|weiter))|ihre? \\p{L}+|deine? \\p{L}+|den chat) ${gap(8)}(?:weitergeleitet|verbunden|übergeben|weitergegeben)`,
    `(?:sie|du) (?:werden|wirst) ${gap(8)}(?:verbunden|weitergeleitet)`, `(?:ich|wir) (?:habe|haben|informiere|informieren) ${gap(3)}(?:kolleg\\p{L}*|mitarbeiter\\p{L}*|team)(?: ${gap(3)}(?:informiert|benachrichtigt))?`,
  ], 'wenn|falls|sobald|sofern|möchten sie|soll ich|könnte|kann'),
  fr: of([
    '(?:je|nous) (?:vous|te) (?:mets?|mettons|passe|passons|transfère|transférons|connecte|connectons|redirige|redirigeons)', '(?:je|nous) (?:transmets|transmettons|transfère|transférons) (?:votre|ta|la|cette|ce|le)(?=.*(?:équipe|conseill|collègue|agent|support|service))',
    `(?:je|nous) (?:vous |te )?(?:vais|allons) (?:vous |te )?(?:mettre|passer|transférer|connecter|rediriger)`, `(?:j ?[’']?ai|nous avons|je viens de|je vous ai) (?:bien )?(?:transmis|transféré|transmettre|transférer|mise? en relation)(?=.*(?:équipe|conseill|collègue|agent|support|relation|demande))`,
    `vous (?:allez être|êtes|serez) ${gap(3)}(?:mise?s? en relation|transférée?s?|connectée?s?|redirigée?s?)`,
  ], 'si|souhaitez|voulez|dès que|lorsque|quand|peux|pouvez|pourrais'),
  es: of([
    '(?:lo|la|le|te|os|los|las) (?:conecto|conectamos|comunico|comunicamos|paso|pasamos|transfiero|transferimos|derivo|derivamos|pongo en contacto|estoy (?:conectando|transfiriendo|comunicando|pasando|derivando))', '(?:estoy|estamos) (?:conectándo|transfiriéndo|comunicándo|pasándo|derivándo)(?:lo|la|le|te|os)',
    '(?:voy|vamos) a (?:conectar|transferir|comunicar|pasar|derivar)(?:lo|la|le|te|os)', '(?:he|hemos) (?:transferido|derivado|pasado|enviado|informado)(?=.*(?:equipo|agente|compañer|asesor|soporte|persona))', '(?:lo|la|le|te) he (?:conectado|transferido|derivado|comunicado|pasado)',
    '(?:será|serás|está siendo|estás siendo) (?:transferid[oa]|conectad[oa]|derivad[oa]|atendid[oa] por)',
  ], 'si|cuando|en cuanto|desea|quiere|quieres|puedo|podría'),
  it: of([
    '(?:la|ti|vi) (?:metto in contatto|collego|colleghiamo|passo|passiamo|trasferisco|trasferiamo|sto (?:mettendo|collegando|passando|trasferendo)|metterò in contatto|collegherò|passerò|trasferirò)', '(?:sto|stiamo) (?:trasferendo|passando|inoltrando|collegando)(?:la|ti)?(?=.*(?:operator|colleg|team|assistenza|person)|la|ti)',
    '(?:ho|abbiamo) (?:inoltrato|trasferito|passato|avvisato)(?=.*(?:operator|colleg|team|assistenza))', '(?:inoltro|inoltriamo) (?:la|questa|il) (?:sua |tua )?(?:richiesta|conversazione|messaggio)',
    '(?:verrà|verrai|sarà|sarai) (?:messo|messa|trasferito|trasferita|collegato|collegata)',
  ], 'se|quando|appena|desidera|vuole|vuoi|posso|potrei'),
  'pt-BR': of([
    '(?:(?:estou|estamos) (?:te |lhe )?(?:transferindo|conectando|encaminhando|passando)|vou (?:te |lhe )?(?:transferir|conectar|encaminhar|passar|colocar))(?=.*(?:você|te|lhe|atendente|equipe|colega|pessoa|humano|time|solicitação|conversa))',
    '(?:(?:eu )?(?:te |lhe )?(?:transfiro|conecto|encaminho)) (?:você|agora|para)', '(?:já )?(?:transferi|encaminhei|passei|avisei|conectei)(?=.*(?:atendente|equipe|colega|time|suporte))', 'você (?:será|está sendo) (?:transferid[oa]|conectad[oa]|encaminhad[oa]|atendid[oa] por)',
  ], 'se|quando|assim que|deseja|quer|gostaria|posso|poderia'),
  nl: of([
    `ik (?:verbind|zet|geef|stuur) (?:u|je|jou|uw \\p{L}+|je \\p{L}+|dit|het) ${gap(8)}(?:door|over|met (?:een|onze|ons) (?:medewerker|collega|team))`, `ik (?:verbind) (?:u|je) (?:nu|direct|even|met)`, `ik ga (?:u|je) ${gap(6)}(?:doorverbinden|verbinden)`,
    `(?:ik heb|we hebben) (?:u|je|uw \\p{L}+|je \\p{L}+|dit|het) ${gap(8)}(?:doorverbonden|doorgestuurd|doorgegeven|overgedragen)`, `(?:u wordt|je wordt) ${gap(8)}(?:doorverbonden|verbonden|overgedragen)`,
  ], 'als|wanneer|zodra|indien|wilt u|wil je|kan|zou'),
  ru: of([
    '(?:соединяю|переключаю|перевожу|подключаю|передаю|соединю|переключу|переведу|соединяем|переключаем|переводим|передаём|передаем) (?:сейчас |я )?(?:вас|тебя|ваш\\p{L}*|этот|чат|диалог|к|на|с)(?=.*(?:оператор|сотрудник|коллег|менеджер|специалист|поддержк|человек|команд|вас|тебя))',
    'я (?:вас |сейчас |уже ){0,3}(?:соединяю|переключаю|соединю|переключу|переведу|соединил\\p{L}*|переключил\\p{L}*|перевел\\p{L}*|перевёл)', '(?:передал|передала|передали|сообщил|сообщила|уведомил|уведомила)(?=.*(?:оператор|сотрудник|коллег|менеджер|специалист|поддержк|команд))', 'вас (?:сейчас )?(?:соединят|переключат|переведут)',
  ], 'если|когда|как только|хотите|могу|можем|желаете'),
  uk: of([
    '(?:зʼєдную|з[\'’]єдную|перемикаю|переводжу|підключаю|передаю|зʼєднаю|з[\'’]єднаю|переведу|перемкну)(?=.*(?:оператор|працівник|колег|менеджер|спеціаліст|фахівц|підтримк|людин|команд|вас|тебе))',
    '(?:передав|передала|передали|повідомив|повідомила)(?=.*(?:оператор|працівник|колег|менеджер|спеціаліст|фахівц|підтримк|команд))', 'вас (?:зараз )?(?:зʼєднають|з[\'’]єднають|переключать|переведуть)',
  ], 'якщо|коли|щойно|хочете|можу|можемо|бажаєте'),
  pl: of([
    '(?:łączę|łączymy|przełączam|przekierowuję|przekazuję|połączę|przekieruję|przekażę|przekazujemy)(?=.*(?:konsultant|pracownik|koleg|zesp|doradc|człowiek|obsług|pani|pana|ciebie|cię|teraz))', '(?:przekazałem|przekazałam|przekierowałem|przekierowałam|przekazaliśmy|powiadomiłem|powiadomiłam)(?=.*(?:konsultant|pracownik|koleg|zesp|doradc|obsług))',
    'zosta(?:nie|niesz|je|jesz) (?:pan |pani )?(?:zaraz |teraz )?(?:połączon\\p{L}*|przekierowan\\p{L}*|przełączon\\p{L}*)',
  ], 'jeśli|jeżeli|gdy|kiedy|chcesz|chce|mogę|możemy'),
  hi: of([
    '(?:मैं |हम )?(?:आपको|आपकी बात|आपकी चैट|आपका अनुरोध|आपका संदेश)(?=.*(?:एजेंट|टीम|इंसान|प्रतिनिधि|सहयोगी|सहकर्मी|व्यक्ति|सपोर्ट|सदस्य))(?=.*(?:जोड़ रह|कनेक्ट कर रह|ट्रांसफ़र कर रह|ट्रांसफर कर रह|भेज रह|जोड़ता|जोड़ती|जोड़ दिया|कनेक्ट कर दिया|भेज दिया|पहुँचा दिया|जोड़ूँगा|जोड़ूंगा)).*',
  ], 'अगर|यदि|चाहें|चाहते|सकता|सकते|सकती'),
  ar: of([
    '(?:سأقوم|أقوم|سوف أقوم|نقوم|سنقوم) (?:الآن )?ب(?:تحويل|توصيل|إحال|ربط)\\p{L}*', '(?:سأحول|أحول|سأوصل|أوصل|سأحيل|أحيل|سأربط|أربط|نحول|سنحول|نوصل|سنوصل)(?:ك|كم)', '(?:يتم|جاري|جارٍ|سيتم) (?:الآن )?(?:تحويلك|توصيلك|تحويلكم|توصيلكم|تحويل محادثتك|تحويل طلبك)',
    '(?:حولتك|حوّلتك|أحلتك|أرسلت طلبك|حولت محادثتك|لقد حولت|قمت بتحويل)\\p{L}*',
  ], 'إذا|اذا|إن|لو|عندما|يمكنني|هل|بمجرد'),
  he: of([
    '(?:אני|אנחנו) (?:כבר |עכשיו )?(?:מעביר|מעבירה|מחבר|מחברת|מעבירים|מחברים|מפנה) (?:אותך|אתכם|את)', '(?:העברתי|חיברתי|הפניתי|עדכנתי) (?:אותך|אתכם|את)(?=.*(?:נציג|צוות|עמית|תמיכה|שירות))', '(?:אעביר|אחבר|נעביר|נחבר|אפנה) (?:אותך|אתכם|את)(?=.*(?:נציג|צוות|אדם|תמיכה|שירות))', 'אתה מועבר|את מועברת|תועבר(?:י|ו)?',
  ], 'אם|כאשר|כש\\p{L}*|תרצה|תרצי|רוצה|אפשר|יכול|יכולה'),
  ur: of([
    '(?:میں |ہم )?آپ (?:کو|کی|کا)(?=.*(?:نمائند|ایجنٹ|ٹیم|انسان|ساتھی|عملے|سپورٹ))(?=.*(?:جوڑ رہ|ملا رہ|منتقل کر رہ|بھیج رہ|منتقل کر دیا|بھیج دیا|جوڑ دیا|ملا دیتا|جوڑتا|پہنچا دی)).*',
  ], 'اگر|چاہیں|چاہتے|سکتا|سکتے|سکتی'),
  id: of([
    'saya (?:akan |sedang |segera |sudah |telah ){0,2}(?:menghubungkan|hubungkan|sambungkan|menyambungkan|alihkan|mengalihkan|teruskan|meneruskan) (?:anda|kamu|percakapan|permintaan|pesan|ke)', '(?:anda|kamu) (?:akan |sedang ){0,2}(?:dihubungkan|dialihkan|disambungkan)(?=.*(?:agen|tim|admin|petugas|staf|cs|operator|manusia|rekan))',
  ], 'jika|kalau|apabila|bila|ketika|setelah|mau|ingin|bisa|dapat'),
  'zh-Hans': of([
    '(?:我|我们|正在|马上|现在|这就|将|会|已|已经)[^。！？，想]{0,6}(?:为您|帮您|给您|为你|帮你|把您|将您|把你|将你)?[^。！？，想]{0,4}(?:转接|转给|转到|转交|接通|联系)[^。！？]{0,8}(?:人工(?!智)|客服|同事|工作人员|真人|团队|专员)', '(?:正在|马上|现在)(?:为|帮|给)[您你]转(?:接|人工)', '(?:已|已经)(?:将|把|为|帮)[^。！？]{0,12}(?:转接|转给|转交|通知)[^。！？]{0,8}(?:人工(?!智)|客服|同事|工作人员|团队|专员)',
  ], '如果|如需|若|要是|需要的话|是否|可以|吗', true),
  ja: of([
    '(?:担当者?|オペレーター|スタッフ|係の者|サポート(?:チーム)?|専門の者|人間の?[^。]{0,4})[^。！？]{0,6}(?:に|へ|と)[^。！？]{0,8}(?:おつなぎ(?:します|いたします|しています|しております|しました)|お繋ぎ(?:します|いたします|しています|しております|しました)|転送(?:します|いたします|しました|しています)|引き継(?:ぎます|ぎました|いでいます)|お取り次ぎ(?:します|いたします))',
  ], '場合|よろしければ|ご希望|でしたら|なら|できます|可能|ましょうか|ますか', true),
  ko: of([
    '(?:상담원|상담사|담당자|직원|사람|팀|고객센터)(?:분)?(?:에게|께|과|와|으로|로|을|를)?[^.!?]{0,10}(?:연결해 ?(?:드리겠습니다|드릴게요|드립니다|드리고 있습니다|드렸습니다|주겠습니다)|연결하겠습니다|연결 중|전달했습니다|전달해 ?(?:드리겠습니다|드렸습니다|드릴게요)|전달하겠습니다|바꿔 ?드리겠습니다)',
  ], '[가-힣]면(?=[\\s,])|경우|드릴까요|수 있', true),
};

const SENTENCES = /(?<=[.!?؟۔।])(?=\s)|(?<=[。！？\n])/u;
const QUESTION = /[?？؟][\s"'»”」)]*$/u;

/** Whether a sentence in this language says the visitor is on the way to a person. */
export function promisesPersonIn(sentence: string, language: string): boolean {
  const promise = PROMISES[language];
  if (!promise || QUESTION.test(sentence)) return false;
  const said = sentence.replace(/[*_`]/g, '').replace(/[\u064b-\u0650\u0652]/g, '').replace(/\s+/g, ' ');
  return promise.says.test(said) && !promise.offer.test(said);
}

/** The text without those sentences; `fallback` when nothing else was said. */
export function withoutPersonPromise(text: string, language: string, fallback: string): string {
  if (!text.split(SENTENCES).some((s) => promisesPersonIn(s, language))) return text;
  const lines = text.split('\n').map((line) => {
    const sentences = line.split(SENTENCES);
    if (!sentences.some((s) => promisesPersonIn(s, language))) return line;
    const kept = sentences.filter((s) => !promisesPersonIn(s, language)).join('').trim();
    return /\p{L}/u.test(kept) ? kept : null;
  });
  return lines.filter((line) => line !== null).join('\n').trim() || fallback;
}
