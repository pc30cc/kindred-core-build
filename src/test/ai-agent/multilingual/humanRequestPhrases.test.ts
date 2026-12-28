// @vitest-environment node
/** Asking for a person without a model, in the seventeen languages (docs/visitor-widget/P2E.md §3); English, Persian and Turkish keep humanRequest.ts. */
import { describe, expect, it } from 'vitest';
import { personRequest, personRequestLanguage } from '../../../../shared/aiHumanRequestPhrases';
import { resolveHumanRequestSignal } from '../../../../server/services/ai-agent/humanRequest';
import { aiFixedLine } from '../../../../server/services/ai-agent/fixedLines';
import { VISITOR_LANGUAGE_IDS, isPackLanguage } from '../../../../shared/visitorLanguages';

const ASKS: Record<string, string[]> = {
  de: ['Ich möchte mit einem Menschen sprechen.', 'Kann ich bitte mit einem Mitarbeiter reden?', 'Verbinden Sie mich mit dem Support!', 'Ich brauche einen Mitarbeiter', 'Gibt es hier einen echten Menschen?', 'Ich will nicht mit dem Bot reden, sondern mit einem Menschen sprechen', 'Mitarbeiter bitte'],
  fr: ['Je voudrais parler à un conseiller.', 'Puis-je parler avec quelqu’un ?', 'Mettez-moi en relation avec un humain', 'Passez-moi un agent s’il vous plaît', 'Je veux un humain'],
  es: ['Quiero hablar con una persona', '¿Puedo hablar con alguien?', 'Páseme con un agente, por favor', 'Necesito un asesor', 'No quiero hablar con un bot, quiero hablar con una persona'],
  it: ['Vorrei parlare con un operatore', 'Posso parlare con una persona vera?', 'Mi passi un operatore, per favore', 'Operatore'],
  'pt-BR': ['Quero falar com um atendente', 'Posso falar com alguém?', 'Me transfere para um atendente', 'atendimento humano por favor'],
  nl: ['Kan ik met een medewerker spreken?', 'Ik wil graag met iemand praten', 'Verbind me met een medewerker', 'Is er een echte persoon?'],
  ru: ['Хочу поговорить с человеком', 'Соедините меня с оператором, пожалуйста', 'Можно связаться с менеджером?', 'Нужен живой человек', 'Оператор!', 'Я не хочу говорить с ботом, соедините с оператором'],
  uk: ['Хочу поговорити з людиною', 'З’єднайте мене з оператором', 'Чи можна поспілкуватися з менеджером?', 'Потрібен оператор'],
  pl: ['Chcę porozmawiać z człowiekiem', 'Proszę połączyć mnie z konsultantem', 'Czy mogę porozmawiać z kimś?', 'Konsultant'],
  hi: ['मुझे किसी इंसान से बात करनी है', 'क्या मैं किसी से बात कर सकता हूँ?', 'मुझे एजेंट से कनेक्ट करें', 'मुझे एक एजेंट चाहिए'],
  ar: ['أريد التحدث مع موظف', 'هل يمكنني التحدث إلى شخص حقيقي؟', 'حوّلني إلى خدمة العملاء', 'أريد موظف', 'عايز اتكلم مع حد من فريق الدعم'],
  he: ['אני רוצה לדבר עם נציג', 'אפשר לדבר עם מישהו?', 'תעבירו אותי לנציג בבקשה', 'נציג אנושי'],
  ur: ['مجھے کسی انسان سے بات کرنی ہے', 'کیا میں نمائندے سے بات کر سکتا ہوں؟', 'مجھے ایجنٹ سے ملا دیں', 'مجھے ایک نمائندہ چاہیے'],
  id: ['Saya ingin berbicara dengan orang', 'Bisa chat dengan CS?', 'Hubungkan saya ke admin', 'mau admin', 'Saya mau bicara sama manusia'],
  'zh-Hans': ['转人工', '我想联系人工客服', '请帮我转接客服', '我要找真人', '能跟客服聊一下吗？', '人工客服'],
  ja: ['担当者と話したいです', 'オペレーターにつないでください', '人と話したい', '有人対応をお願いします', 'スタッフの方とチャットできますか'],
  ko: ['상담원과 이야기하고 싶어요', '상담원 연결해 주세요', '사람이랑 대화하고 싶습니다', '실제 사람 있나요?', '직원 바꿔주세요'],
};

/** About the product, the answer or somebody else: nobody asks to be put through. */
const NO_REQUEST = [
  'Können meine Kunden mit einem Mitarbeiter chatten?', 'Ich möchte einen Mitarbeiter-Account anlegen', 'Wie viele Mitarbeiter sind im Tarif enthalten?', 'Ich brauche keinen Menschen, danke',
  'Est-ce que mes clients peuvent parler avec un conseiller ?', 'Combien d’agents sont inclus ?', '¿Mis clientes pueden hablar con un agente?', '¿Cuántos agentes incluye el plan?', 'No quiero hablar con una persona',
  'Quanti operatori sono inclusi?', 'I miei clienti possono parlare con un operatore?', 'Quantos atendentes posso adicionar?', 'Hoeveel medewerkers kan ik toevoegen?', 'Mijn klanten willen met een medewerker chatten',
  'Сколько операторов входит в тариф?', 'Могут ли клиенты общаться с оператором?', 'Человек оплатил заказ, а письма нет', 'Скільки операторів у тарифі?', 'Ilu konsultantów mogę dodać?', 'Nie potrzebuję konsultanta',
  'प्लान में कितने एजेंट हैं?', 'كم عدد الموظفين في الخطة؟', 'هل يمكن للعملاء التحدث مع موظف؟', 'كم تكلفة الشحن إلى دبي؟', 'כמה נציגים כלולים בתוכנית?', 'پلان میں کتنے ایجنٹ شامل ہیں؟', 'کراچی تک ڈیلیوری میں کتنا وقت لگتا ہے؟',
  'Berapa admin yang termasuk dalam paket?', 'Saya butuh akun admin', 'Pengunjung bisa chat dengan admin?', '套餐包含多少客服坐席？', '你们的人工智能怎么用？', '客户可以跟客服聊天吗？', '大阪までの送料はいくらですか？', 'スタッフは何人まで追加できますか？',
  '상담원은 몇 명까지 추가할 수 있나요?', '고객이 상담원과 채팅할 수 있나요?', 'Was kostet der Versand?', 'Quanto custa o frete?', 'How many agents are included?', 'هزینه ارسال چقدر است؟', 'Kargo ücreti ne kadar?', '',
];

/** Said another way than with a verb and "with" (the review of P2E). */
const ASKS_TOO = [
  'Kundenservice bitte', 'Mitarbeiter sprechen', 'Gibt es hier einen Mitarbeiter?', 'Kann mir ein Mitarbeiter helfen?', 'Kann ich einen Mitarbeiter sprechen?', 'Bitte einen Mitarbeiter',
  'service client', 'Je souhaite être mis en relation avec un conseiller', 'Quiero atención humana', 'un agente por favor', 'Mi può passare un operatore?', 'Kan ik iemand spreken?',
  'Можно с человеком поговорить?', 'Оператора пожалуйста', 'Nie chcę rozmawiać z botem, chcę człowieka', 'Proszę o połączenie z konsultantem', '我想和人说话', '找客服',
  'Kann ich mit einer anderen Person sprechen?', 'Можна покликати оператора?',
];
/** The business's own people: "your team" is not the visitor's. */
const YOUR_TEAM = [
  'Ich möchte bitte mit einem echten Menschen aus Ihrem Team reden.',
  'Kann ich mit jemandem aus eurem Team sprechen?',
  'Je voudrais parler à une vraie personne de votre équipe s’il vous plaît.',
  'Quiero hablar con una persona real de su equipo, por favor',
  'Vorrei parlare con una persona vera del vostro team',
  'Quero falar com uma pessoa de verdade da sua equipe',
  'Ik wil graag met een echt persoon uit uw team praten',
  'Хочу поговорить с живым человеком из вашей команды',
  'Хочу поговорити з живою людиною з вашої команди',
  'Chcę porozmawiać z prawdziwą osobą z waszego zespołu',
  'मुझे आपकी टीम के किसी असली इंसान से बात करनी है',
  'أريد التحدث مع شخص حقيقي من فريقكم من فضلك',
  'אני רוצה לדבר עם אדם אמיתי מהצוות שלכם',
  'مجھے آپ کی ٹیم کے کسی اصلی انسان سے بات کرنی ہے',
  'Saya ingin bicara dengan orang asli dari tim Anda',
  '我想和你们团队的真人聊聊',
  '御社のチームの本物の人と話したいです',
  '귀사 팀의 실제 상담원과 이야기하고 싶어요',
];
/** The visitor's own people and tools, or another person: about the product. */
const NO_REQUEST_EITHER = [
  'Kann mir jemand helfen?', 'Alguém pode me ajudar?', 'Kann ich die Seite von hier erreichen?', 'Warum kann ich den Warenkorb nicht erreichen?',
  'Posso conversar com minha equipe no aplicativo?', 'Puis-je parler à mon équipe avec votre outil ?', '¿Puedo hablar con mi equipo en la app?', 'Ich möchte mit meinen Kollegen chatten', 'Ik wil met mijn team chatten',
  'Kann ich an eine andere Person schreiben?', '我想找客服系统', 'Могу ли я общаться с моей командой?', 'Czy mogę rozmawiać z moim zespołem?', 'Posso parlare con il mio team?', 'Bisa chat dengan tim saya di aplikasi?',
  'هل يمكنني التحدث مع فريقي؟', 'क्या मैं अपनी टीम से बात कर सकता हूँ?', '우리 팀 직원과 대화할 수 있나요?', '自分のチームのスタッフとチャットできますか？',
];

describe('asking for a person', () => {
  it.each(YOUR_TEAM)('of your team: %s', (text) => { expect(personRequest(text)).not.toBeNull(); });
  it.each(ASKS_TOO)('also: %s', (text) => { expect(personRequest(text)).not.toBeNull(); });
  it.each(NO_REQUEST_EITHER)('no request either: %s', (text) => { expect(personRequest(text)).toBeNull(); });
  it('knows when a phrase may mean something else', () => {
    expect(personRequest('Ich möchte mit einem Menschen sprechen')).toEqual({ languages: ['de'], sure: true });
    expect(personRequest('Kann ich in der App mit einem Mitarbeiter chatten?')).toMatchObject({ sure: false });
    expect(personRequest('un agente por favor')?.languages).toContain('es');
  });

  it('has phrases for every language the hand-written rules lack', () => {
    expect(Object.keys(ASKS).sort()).toEqual(VISITOR_LANGUAGE_IDS.filter(isPackLanguage).sort());
  });
  it.each(Object.entries(ASKS).flatMap(([id, texts]) => texts.map((t) => [id, t] as const)))('%s: %s', (_, text) => {
    expect(personRequestLanguage(text)).not.toBeNull();
  });
  it.each(NO_REQUEST)('no request: %s', (text) => { expect(personRequestLanguage(text)).toBeNull(); });

  it('the other three keep their own rules, and those do not read these languages', () => {
    for (const text of ['I want to talk to a person', 'می‌خواهم با اپراتور صحبت کنم', 'Temsilciyle görüşmek istiyorum']) expect(resolveHumanRequestSignal({ text }).explicit).toBe(true);
    expect(resolveHumanRequestSignal({ text: ASKS.de[0] }).explicit).toBe(false);
  });

  it.each(VISITOR_LANGUAGE_IDS.filter(isPackLanguage))('%s: what the assistant itself says is no request', (id) => {
    // A visitor who quotes the hint is asking; the greeting, the introduction and the price line are not.
    for (const key of ['greeting', 'triggerGreeting', 'offTopic', 'pageNoUrl', 'offlineContact'] as const) expect(personRequestLanguage(aiFixedLine(key, id)), key).toBeNull();
  });
});
