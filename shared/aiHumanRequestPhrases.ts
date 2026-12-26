/**
 * "I want to talk to a person", in the seventeen visitor languages the rules
 * of server/services/ai-agent/humanRequest.ts do not know (those know English,
 * Persian and Turkish). Read only while the AI answers in more than the
 * region's languages (docs/visitor-widget/P2E.md §3), beside the model's
 * reading of the message, so that a visitor reaches the team when that call
 * failed, was slow or was not allowed.
 *
 * The common ways to say it, not every one: a verb and the person together, a
 * "real person", or the role alone. A question about the product ("can my
 * customers talk to an agent?", "can I chat with my team in the app?") and "I
 * do not want a person" are no requests. Where the model did read the message,
 * its word counts before these (humanRequest.ts).
 *
 * Pure. No lookbehind; every gap between two words is bounded.
 */

interface Phrases {
  /** Whole words, one space between them. */
  ask: readonly string[];
  /** The message is nothing but this. */
  bare?: string;
  /** Somebody else would talk to the person: a question about the product. */
  others: string;
  /** The visitor's own colleagues and tools ("with my team"): a question about the product too. */
  own: string;
  /** Not. */
  no?: string;
  /** No spaces between words. */
  dense?: boolean;
}

const upTo = (n: number) => `(?:\\S+ ){0,${n}}`;
/** "I need an agent account". */
const NOT_PRODUCT = '(?! (?:account|konto|kont|konta|zugang|lizenz|cuenta|licencia|compte|licence|conta|licença|licenza|licentie|аккаунт|акаунт|akun|lisensi|seat|plan)\\p{L}*)';

/** "客服系统", a help desk and not the people of one. */
const NOT_TOOL = '(?!系统|系統|软件|軟件|軟體|工具|平台|机器人|機器人|功能|插件|坐席|按钮|按鈕|代码|代碼|电话是|電話是|产品|產品)';

const de = '(?:mensch(?:en)?|leuten|team|service|mitarbeiter(?:n|in)?|person|berater(?:n|in)?|kundenservice|kundendienst|kundenbetreuer|support|jemand(?:em|en)?|kolleg(?:e|en|in)|ansprechpartner)';
const fr = '(?:conseiller|conseillère|humain|personne|agent|quelqu un|opérateur|opératrice|support|service client|équipe|responsable)';
const es = '(?:persona|humano|agente|alguien|asesora?|operadora?|representante|soporte|atención al cliente|equipo)';
const it = '(?:persona|umano|operatore|operatrice|qualcuno|assistenza|consulente|addetto|team)';
const pt = '(?:pessoa|humano|atendente|alguém|operadora?|suporte|consultora?|representante|equipe|time)';
const nl = '(?:medewerker|mens|persoon|iemand|klantenservice|collega|team)';
const ru = '(?:человек\\p{L}*|оператор\\p{L}*|сотрудник\\p{L}*|менеджер\\p{L}*|кем нибудь|кем то|поддержк\\p{L}*|специалист\\p{L}*|консультант\\p{L}*|людьми|живым)';
const uk = '(?:людин\\p{L}*|оператор\\p{L}*|працівник\\p{L}*|менеджер\\p{L}*|кимось|кимсь|підтримк\\p{L}*|спеціаліст\\p{L}*|консультант\\p{L}*|фахівц\\p{L}*)';
const pl = '(?:człowiek\\p{L}*|konsultant\\p{L}*|pracownik\\p{L}*|kimś|osob\\p{L}*|doradc\\p{L}*|obsług\\p{L}*|kogoś)';
const hi = '(?:इंसान|व्यक्ति|आदमी|एजेंट|प्रतिनिधि|कस्टमर केयर|किसी|सदस्य|टीम|ऑपरेटर|कर्मचारी)';
const ar = '(?:شخص|انسان|موظف|ممثل|احد|الدعم|خدمة|وكيل|بشري|فريق|مندوب|الموظف|الموظفين)\\S*';
const he = '(?:נציג|נציגה|נציגי|אדם|בן אדם|בנאדם|מישהו|מישהי|הצוות|השירות|התמיכה)';
const ur = '(?:انسان|نمائندے|نمائندہ|ایجنٹ|شخص|فرد|کسی|عملے|سپورٹ|ٹیم|آپریٹر)';
const id = '(?:orang|manusia|agen|cs|admin|petugas|seseorang|staf|tim|customer service|operator|perwakilan)';

const PHRASES: Record<string, Phrases> = {
  de: {
    ask: [
      `mit ${upTo(3)}${de} ${upTo(3)}(?:sprechen|reden|chatten|telefonieren|schreiben|verbinden|verbunden)`,
      `(?:zu|an) ${upTo(3)}${de} ${upTo(3)}(?:verbinden|verbunden|weiterleiten|weitergeleitet|weiterverbinden|durchstellen)`,
      // "Kann ich einen Mitarbeiter sprechen?", "Kann mir ein Mitarbeiter helfen?"
      `(?:ich|wir) ${upTo(4)}(?:menschen|mitarbeiter(?:in)?|person|berater(?:in)?|jemanden|ansprechpartner) (?:sprechen|erreichen)`,
      '(?:mitarbeiter(?:in)?|berater(?:in)?|kundenservice|kundendienst|menschen) sprechen',
      '(?:kann|könnte|könnten|darf) (?:mir|uns) (?:bitte )?(?:(?:ein|eine) (?:mensch|mitarbeiter(?:in)?|berater(?:in)?)|jemand (?:vom support|vom team|aus dem team)) (?:helfen|weiterhelfen|antworten|schreiben)',
      '(?:gibt es|ist|sind) (?:hier |da |denn )*(?:ein|einen|eine|jemand|auch ein|auch einen) (?:mensch|menschen|mitarbeiter(?:in)?|berater(?:in)?)(?: hier| da| online| erreichbar| verfügbar)?$',
      `(?:bitte|gerne?) (?:einen?|eine[nr]) (?:menschen|mitarbeiter(?:in)?|berater(?:in)?)${NOT_PRODUCT}`,
      `(?:sprechen|reden|chatten|verbinden|verbinde) ${upTo(3)}mit ${upTo(2)}${de}`,
      '(?:echten?|richtigen?|lebenden?) (?:menschen?|person|mitarbeiter(?:in)?)',
      `ich (?:will|möchte|brauche|hätte gern(?:e)?) (?:bitte )?(?:einen?|eine[nr]) (?:menschen|mitarbeiter(?:in)?|berater(?:in)?|ansprechpartner)${NOT_PRODUCT}`,
    ],
    bare: '(?:mensch|(?:einen? )?(?:mitarbeiter(?:in)?|berater(?:in)?|menschen)|menschlicher mitarbeiter|kundenservice|kundendienst|kundenbetreuung)', own: '(?:(?:mein|unser)(?:e[mnrs]?)? (?:\\S+ )?(?:kolleg\\p{L}*|team|teams|mitarbeiter\\p{L}*|support|leuten|agenten))', others: '(?:kunden|besucher|nutzer|benutzer)', no: '(?:nicht|kein(?:e|en)?)',
  },
  fr: {
    ask: [
      `(?:parler|discuter|échanger|communiquer|chatter) ${upTo(3)}(?:à|a|avec) ${upTo(3)}${fr}`,
      `(?:mettez|passez|transférez|connectez|mets|passe) moi ${upTo(4)}${fr}`,
      `(?:être )?(?:mise?s?|entrer|me mettre|nous mettre) en (?:relation|contact|communication) avec ${upTo(3)}${fr}`,
      '(?:contacter|joindre|appeler) (?:un|une|le|la|votre) (?:conseiller|conseillère|humain|agent|service client|support|opérateur)',
      '(?:un|une) (?:conseiller|conseillère|agent|humain|personne) (?:peut|pourrait|peut il|peut elle) (?:il |elle )?(?:m |me |nous )(?:aider|répondre|rappeler)',
      '(?:vraie? personne|vrai humain|être humain|conseiller humain|agent humain|personne réelle)',
      `(?:je veux|je voudrais|j aimerais|j ai besoin d|il me faut) (?:une? |avoir )*(?:conseiller|conseillère|humain|agent|opérateur)${NOT_PRODUCT}`,
    ],
    bare: '(?:(?:une? |le )?(?:conseiller|humain|agent|opérateur|service client))', own: '(?:(?:mon|ma|mes|notre|nos) (?:\\S+ )?(?:équipe|équipes|collègues?|agents|conseillers|support|personnel))', others: '(?:(?:mes|nos|les|leurs|des) (?:clients?|visiteurs?|utilisateurs?))', no: '(?:ne|n|pas)',
  },
  es: {
    ask: [
      `(?:hablar|chatear|comunicarme|contactar|conversar) ${upTo(2)}con ${upTo(3)}${es}`,
      `(?:páseme|pásame|comuníqueme|comunícame|conécteme|conéctame|transfiérame|transfiéreme|póngame) ${upTo(3)}(?:con|a) ${upTo(3)}${es}`,
      `(?:atención|asistencia|ayuda) (?:humana|de una persona|personal)`,
      `(?:ponerme|pongan|pónganme) en contacto con ${upTo(3)}${es}`,
      '(?:me|nos) (?:puede|podría|pueden) (?:atender|ayudar) (?:una persona|un agente|un humano|un asesor)', '(?:puede|podría) (?:atenderme|ayudarme) (?:una persona|un agente|un humano|un asesor)',
      '(?:persona real|persona de verdad|agente humano|ser humano|asesor humano|persona humana)',
      `(?:quiero|necesito|quisiera|me gustaría) (?:un|una) (?:agente|asesora?|humano|persona|operadora?)${NOT_PRODUCT}`,
    ],
    bare: '(?:(?:una? )?(?:agente|humano|asesora?|operadora?|persona|representante)|atención al cliente|servicio al cliente)', own: '(?:(?:mis?|nuestr[oa]s?) (?:\\S+ )?(?:equipos?|compañer[oa]s?|agentes|colegas|empleados|soporte|asesores))', others: '(?:clientes|visitantes|usuarios)', no: '(?:no)',
  },
  it: {
    ask: [
      `(?:parlare|chattare|comunicare|parlo) ${upTo(2)}(?:con|a) ${upTo(3)}${it}`,
      `(?:mi passi|passami|mi colleghi|collegami|mi metta in contatto|mettimi in contatto|mi trasferisca) ${upTo(3)}${it}`,
      `(?:passare|passarmi|mettermi in contatto|essere messo in contatto|essere messa in contatto|collegarmi) ${upTo(2)}${it}`,
      '(?:può|potrebbe) (?:aiutarmi|rispondermi) (?:una persona|un operatore)', '(?:assistenza|supporto) (?:umana|umano)',
      '(?:persona (?:vera|reale)|operatore umano|essere umano)',
      `(?:voglio|vorrei|mi serve|ho bisogno di) (?:un|una|uno) (?:operatore|operatrice|persona|umano|consulente)${NOT_PRODUCT}`,
    ],
    bare: '(?:(?:un )?(?:operatore|umano)|(?:una )?persona|servizio clienti|assistenza clienti)', own: '(?:(?:mio|mia|miei|mie|nostro|nostra|nostri|nostre) (?:\\S+ )?(?:team|operatori|collegh[ie]|squadra|personale|supporto))', others: '(?:clienti|visitatori|utenti)', no: '(?:non)',
  },
  'pt-BR': {
    ask: [
      `(?:falar|conversar|falo) ${upTo(2)}(?:com|c) ${upTo(3)}${pt}`,
      `(?:me transfir\\p{L}*|me transfere|transferir|me passa|me passe|me conecta|me conecte|me encaminh\\p{L}*) ${upTo(3)}${pt}`,
      '(?:um atendente|uma pessoa) (?:pode|poderia) me (?:ajudar|atender)',
      `(?:entrar em contato|ser atendido|ser atendida) (?:com|por) ${upTo(3)}${pt}`,
      '(?:atendente humano|pessoa real|pessoa de verdade|atendimento humano|ser humano)',
      `(?:quero|preciso de|gostaria de|queria) (?:um|uma) (?:atendente|pessoa|humano|operadora?|consultora?)${NOT_PRODUCT}`,
    ],
    bare: '(?:(?:uma? )?(?:atendente|humano|operador|pessoa)|atendimento ao cliente|suporte humano)', own: '(?:(?:minhas?|meus?|nossas?|nossos?) (?:\\S+ )?(?:equipes?|times?|atendentes|colegas|funcionários|suporte))', others: '(?:clientes|visitantes|usuários)', no: '(?:não|nao)',
  },
  nl: {
    ask: [
      `met ${upTo(3)}${nl} ${upTo(3)}(?:spreken|praten|chatten|verbinden|doorverbinden|verbonden)`,
      `(?:spreken|praten|chatten|verbind) ${upTo(3)}met ${upTo(2)}${nl}`,
      `(?:ik|we) ${upTo(2)}(?:iemand|een mens|een medewerker|een persoon|de klantenservice) (?:spreken|bereiken)`,
      '(?:kan|zou) (?:een medewerker|een mens) (?:mij|me|ons) (?:helpen|kunnen helpen)',
      '(?:echte?|menselijke) (?:mens|persoon|medewerker)',
      `ik (?:wil|zoek|heb) (?:graag )?een (?:medewerker|mens)(?: nodig)?${NOT_PRODUCT}`,
    ],
    bare: '(?:(?:een )?(?:medewerker|mens)|klantenservice)', own: '(?:(?:mijn|onze?) (?:\\S+ )?(?:team|collega\\S*|medewerkers|personeel|support))', others: '(?:klanten|bezoekers|gebruikers)', no: '(?:niet|geen)',
  },
  ru: {
    ask: [
      `(?:поговорить|говорить|пообщаться|связаться|соединиться|побеседовать) ${upTo(2)}со? ${upTo(3)}${ru}`,
      `со? ${upTo(2)}${ru} ${upTo(2)}(?:поговорить|пообщаться|связаться|побеседовать|соединиться)`,
      '(?:оператора|менеджера|человека|сотрудника|консультанта|специалиста) (?:мне |сюда )?(?:пожалуйста|позовите|дайте|на связь)',
      '(?:позвать|вызвать|пригласить|подключить) (?:оператора|менеджера|человека|сотрудника|консультанта|специалиста)',
      `(?:соедините|соедини|переключите|переключи|переведите|свяжите|позовите|позови) ${upTo(4)}${ru}`,
      '(?:жив(?:ой|ого|ым|ому)|реальн(?:ый|ого|ым)) (?:человек\\p{L}*|оператор\\p{L}*|сотрудник\\p{L}*)',
      `(?:нужен|хочу|дайте|требуется) (?:мне )?(?:оператор|оператора|человек|сотрудник|менеджер|консультант)(?!\\p{L})${NOT_PRODUCT}`,
    ],
    bare: '(?:оператора?|человек|человека|менеджер|менеджера|позовите оператора|служба поддержки)', own: '(?:(?:мо(?:й|им|ими|их|ей|ему|его|я|и)|наш\\p{L}*|сво(?:им|ими|их|ей|ему|его)) (?:\\S+ )?(?:команд\\p{L}*|коллег\\p{L}*|сотрудник\\p{L}*|оператор\\p{L}*|менеджер\\p{L}*|людьми))', others: '(?:клиент\\p{L}*|посетител\\p{L}*|пользовател\\p{L}*)', no: '(?:не)',
  },
  uk: {
    ask: [
      `(?:поговорити|говорити|поспілкуватися|зв язатися|з єднатися) ${upTo(2)}(?:з|із|зі) ${upTo(3)}${uk}`,
      `(?:з|із|зі) ${upTo(2)}${uk} ${upTo(2)}(?:поговорити|поспілкуватися|зв язатися)`,
      '(?:оператора|менеджера|людину|працівника|консультанта|спеціаліста) (?:мені )?(?:будь ласка|покличте|дайте)',
      '(?:покликати|викликати|запросити|підключити) (?:оператора|менеджера|людину|працівника|консультанта|спеціаліста)',
      `(?:з єднайте|переключіть|перемкніть|переведіть|зв яжіть|покличте) ${upTo(4)}${uk}`,
      '(?:жив(?:а|ою|ий|им|ої|ого)|реальн(?:а|ою|ий|им)) (?:людин\\p{L}*|оператор\\p{L}*|працівник\\p{L}*)',
      `(?:потрібен|потрібна|хочу|дайте) (?:мені )?(?:оператор|оператора|людина|людину|працівник|менеджер|консультант)(?!\\p{L})${NOT_PRODUCT}`,
    ],
    bare: '(?:оператор|оператора|людина|людину|менеджер|менеджера|служба підтримки)', own: '(?:(?:мо(?:їм|їми|їх|єю|й|я|ї)|наш\\p{L}*|сво(?:їм|їми|їх|єю)) (?:\\S+ )?(?:команд\\p{L}*|колег\\p{L}*|працівник\\p{L}*|оператор\\p{L}*|менеджер\\p{L}*))', others: '(?:клієнт\\p{L}*|відвідувач\\p{L}*|користувач\\p{L}*)', no: '(?:не)',
  },
  pl: {
    ask: [
      `(?:porozmawiać|rozmawiać|pogadać|skontaktować się|połączyć się|pogadam) ${upTo(2)}(?:z|ze) ${upTo(3)}${pl}`,
      `(?:połącz|połączcie|przełącz|przekieruj|proszę połączyć|proszę mnie połączyć) ${upTo(4)}${pl}`,
      `(?:połączenie|rozmow[aęy]|kontakt) (?:z|ze) ${upTo(3)}${pl}`,
      '(?:czy )?(?:może|mógłby) mi (?:konsultant|człowiek) pomóc', '(?:chcę|wolę|poproszę) (?:żywego )?(?:człowieka|konsultanta)',
      '(?:żyw\\p{L}*|prawdziw\\p{L}*) (?:człowiek\\p{L}*|osob\\p{L}*|konsultant\\p{L}*)',
      `(?:chcę|potrzebuję|poproszę|proszę o) (?:człowieka|konsultanta|pracownika|doradcę|doradcy|kontakt z (?:człowiekiem|konsultantem))${NOT_PRODUCT}`,
    ],
    bare: '(?:konsultanta?|człowieka?|biuro obsługi klienta|obsługa klienta)', own: '(?:(?:mo(?:im|imi|ich|ją|jego|jemu)|nasz\\p{L}*|swo(?:im|imi|ich|ją)) (?:\\S+ )?(?:zesp\\p{L}*|koleg\\p{L}*|pracownik\\p{L}*|konsultantami|współpracownik\\p{L}*))', others: '(?:klienci|klientów|klientom|użytkowni\\p{L}*|odwiedzający\\p{L}*)', no: '(?:nie)',
  },
  hi: {
    ask: [
      `${hi} ${upTo(3)}(?:से|के साथ) ${upTo(3)}(?:बात|चैट|संपर्क|कनेक्ट|जोड़\\p{L}\\p{M}*|जोड़ें|जोड़िए|मिला\\S*)`,
      '(?:कोई|किसी) (?:इंसान|व्यक्ति|एजेंट) (?:मेरी|से) (?:मदद|सहायता)',
      '(?:असली|वास्तविक|सच के) (?:इंसान|व्यक्ति|आदमी)',
      '(?:मुझे|हमें) (?:एक |कोई )?(?:एजेंट|इंसान|ऑपरेटर|प्रतिनिधि) चाहिए',
    ],
    bare: '(?:एजेंट|इंसान|ऑपरेटर|कस्टमर केयर)', own: '(?:(?:मेरी|मेरे|अपनी|अपने|हमारी|हमारे) (?:\\S+ )?(?:टीम|एजेंट\\S*|कर्मचारि\\S*|साथि\\S*|सहकर्मि\\S*))', others: '(?:ग्राहक\\S*|यूज़र\\S*|विज़िटर\\S*)', no: '(?:नहीं|मत)',
  },
  ar: {
    ask: [
      `(?:اتحدث|التحدث|تحدث|اتكلم|التكلم|احكي|اكلم|اتواصل|التواصل|الدردشة|التكلم) ${upTo(2)}(?:مع |الي )?${upTo(2)}${ar}`,
      `(?:حولني|وصلني|اوصلني|حولوني|وصلوني|تحويلي|توصيلي) ${upTo(3)}(?:ال|ب|ل|لل)?${ar}`,
      '(?:شخص|انسان|موظف) (?:حقيقي|بشري)',
      `(?:اريد|ابغي|ابي|عايز|عاوز|بدي|احتاج|اطلب) (?:الي )?(?:موظف|موظفا|شخص|شخصا|انسان|انسانا|ممثل|مندوب)(?!\\p{L})`,
    ],
    bare: '(?:موظف|انسان|ممثل|خدمة|مندوب)', own: '(?:فريقي|فريقنا|زملائي|زملائنا|موظفي|موظفينا|موظفيي)', others: '(?:لل?|ال)?(?:عملاء|عملائي|عملاؤنا|زوار|زبائن|زبائني|مستخدمين)', no: '(?:لا|ليس|بدون)',
  },
  he: {
    ask: [
      `(?:לדבר|לשוחח|להתכתב|אדבר) ${upTo(2)}עם ${upTo(2)}${he}`,
      `(?:העבירו|תעבירו|חברו|תחברו|העבר|חבר|תעביר|תחבר|להעביר|לחבר) ${upTo(2)}ל${he}`,
      '(?:נציג|נציגה|אדם|בן אדם) (?:אמיתי|אמיתית|אנושי|אנושית)',
      '(?:רוצה|צריך|צריכה|אפשר|מבקש|מבקשת) (?:נציג|נציגה|בן אדם)',
    ],
    bare: '(?:נציג|נציגה|נציג אנושי|שירות לקוחות)', own: '(?:(?:הצוות|צוות|הנציגים|העובדים|הקולגות) (?:\\S+ )?(?:שלי|שלנו))', others: '(?:לקוחות|הלקוחות|לקוחותיי|מבקרים|משתמשים)', no: '(?:לא)',
  },
  ur: {
    ask: [
      `${ur} ${upTo(3)}سے ${upTo(3)}(?:بات|رابطہ|چیٹ|ملا\\S*|جوڑ\\S*|کنیکٹ)`,
      '(?:اصلی|حقیقی) (?:انسان|شخص|بندے)',
      '(?:مجھے|ہمیں) (?:ایک |کوئی )?(?:نمائندہ|ایجنٹ|انسان|آپریٹر) چاہیے',
    ],
    bare: '(?:نمائندہ|ایجنٹ|آپریٹر|کسٹمر سروس)', own: '(?:(?:میری|میرے|اپنی|اپنے|ہماری|ہمارے) (?:\\S+ )?(?:ٹیم|عملے|ساتھیوں|ایجنٹوں|ایجنٹس))', others: '(?:گاہک\\S*|صارف\\S*|کسٹمرز)', no: '(?:نہیں|مت)',
  },
  id: {
    ask: [
      `(?:bicara|berbicara|ngobrol|chat|chatting|bercakap|terhubung|ngomong) ${upTo(2)}(?:dengan|sama|ke|dgn) ${upTo(2)}${id}`,
      `(?:hubungkan|sambungkan|alihkan|pindahkan|hubungin) ${upTo(4)}${id}`,
      '(?:orang|manusia) (?:asli|sungguhan|beneran|langsung)',
      `(?:mau|ingin|butuh|minta|perlu) (?:cs|admin|agen|operator|manusia|petugas)(?!\\p{L})${NOT_PRODUCT}`,
    ],
    bare: '(?:cs|admin|operator|agen|customer service|layanan pelanggan)', own: '(?:(?:tim|rekan|agen|staf|karyawan|operator) (?:\\S+ )?(?:saya|kami|sendiri))', others: '(?:pelanggan|pengunjung|pengguna)', no: '(?:tidak|jangan|nggak|gak)',
  },
  'zh-Hans': {
    dense: true,
    ask: [
      `[转轉接找叫][^\\s]{0,3}(?:人工(?!智)|真人|客服|工作人员|工作人員)${NOT_TOOL}`,
      '[跟和与與同](?:真的)?人(?:类|類)?(?:直接)?(?:说|說|聊|谈|談|沟通|溝通|对话|對話|讲|講)',
      '(?:想|要|需要|请|請|能|可以|帮我|幫我)[^\\s]{0,6}(?:联系|聯繫|聯絡)?(?:人工(?!智|费|費|成本)|真人)(?!.{0,3}(?:多少|几点|幾點))',
      `[跟和与與同][^\\s]{0,4}(?:真人|人工(?!智)|客服|工作人员|工作人員)${NOT_TOOL}[^\\s]{0,4}(?:说|說|聊|谈|談|沟通|溝通|对话|對話|通话|通話|联系|聯繫)`,
    ],
    bare: '(?:人工|真人|人工客服|真人客服|人工服务|人工服務|客服|找客服|在线客服|在線客服)', own: '(?:我的|我们的|我們的|我们|我們|自己的)(?:客服|团队|團隊|同事|员工|員工|坐席)', others: '(?:客户|客戶|访客|訪客|用户|用戶|顾客|顧客)', no: '(?:不想|不要|不用|不需要)',
  },
  ja: {
    dense: true,
    ask: [
      '(?:人間|担当者?|担当の方|オペレーター|スタッフ|係の?[人方]|生身の人|本物の人|誰か|サポートの[人方])[^\\s]{0,4}[とにへ][^\\s]{0,6}(?:話|はな|つな|繋|代わ|替わ|チャット|相談)',
      '(?:人と(?:直接)?話)', '有人(?:対応|チャット|オペレーター)[^\\s]{0,6}(?:お願い|希望|たい|して)',
    ],
    bare: '(?:オペレーター|有人対応|担当者|カスタマーサポート)', own: '(?:(?:自分|私|私たち|弊社|うち|自社|当社|社内)の?(?:チーム|スタッフ|担当者|同僚|オペレーター))', others: '(?:お客様|顧客|訪問者|ユーザー)', no: '(?:たくない|不要)',
  },
  ko: {
    dense: true,
    ask: [
      '(?:상담원|상담사|사람|직원|담당자|매니저|고객센터)(?:분)?(?:과|와|이랑|랑|하고|에게|한테|께|으로|로|을|를|이)? ?(?:직접 |좀 |바로 )?(?:이야기|얘기|대화|말하|말씀|통화|상담|연결|채팅|바꿔|불러)',
      '(?:진짜|실제) (?:사람|상담원|직원)',
    ],
    bare: '(?:상담원|상담사|사람|상담원 연결|고객센터)', own: '(?:(?:^|[^\\p{L}])(?:제|내|우리|저희) ?(?:팀|직원|상담원|동료))', others: '(?:고객(?!센터)|방문자|사용자|손님)', no: '(?:싶지 않|필요 없|말고 봇)',
  },
};

const BOT = /(?:^|[^\p{L}])(?:chat ?bots?|bots?|botem|botowi|robots?|robotem|roboter|robô|ki|ia|ai|sztuczn\p{L}*|бот\p{L}*|робот\p{L}*|ии|ші|البوت|بوت|روبوت|الروبوت|בוט|הבוט|רובוט|बॉट|रोबोट|بوٹ|روبوٹ)(?!\p{L})|机器人|機器人|人工智能|ボット|ロボット|봇|로봇/u;

/**
 * Words that can make a question about the product, or name somebody else, out
 * of a phrase above: then a model is asked where one may be.
 */
const UNSURE = new RegExp('(?:^| )(?:app|apps|aplicativo|aplicación|application|applicazione|anwendung|software|tool|tools|system|système|sistema|systeem|plattform|platform|plateforme|widget|plugin|dashboard|crm|api|plan|tarif|konto|account|cuenta|compte|conta|outil|outils|herramienta|strumento|ferramenta|приложени\\p{L}*|систем\\p{L}*|тариф\\p{L}*|програм\\p{L}*|aplikac\\p{L}*|aplikasi|fitur|تطبيق|التطبيق|النظام|باقة|אפליקציה|מערכת|ऐप|सॉफ्टवेयर|ایپ|سافٹ ویئر'
  + '|team|teams|equipe|equipo|équipe|time|tim|команд\\p{L}*|zesp\\p{L}*|kolleg\\p{L}*|collega\\S*|collègues?|colegas?|jemand\\p{L}*|quelqu un|alguien|qualcuno|alguém|iemand|кем нибудь|кем то|кимось|кимсь|kimś|andere\\p{L}*|autre|otra|otro|altra|altro|outra|outro|друг\\p{L}*|інш\\p{L}*|inn\\p{L}*)(?= |$)|系统|软件|平台|功能|产品|アプリ|システム|機能|ツール|앱|시스템|기능|프로그램', 'u');

/** Punctuation, vowel marks and the alefs' hamzas away; one space between words. */
function plain(text: string): string {
  return text.slice(0, 600).normalize('NFC').toLowerCase()
    .replace(/[\u064b-\u0652\u0640\u200c-\u200f]/g, '').replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي')
    // Customer service is the team, not somebody's customers.
    .replace(/خدمة العملاء/g, 'خدمة')
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();
}

const RULES = Object.entries(PHRASES).map(([language, p]) => {
  const words = (source: string) => new RegExp(p.dense ? source : `(?:^| )(?:${source})(?= |$)`, 'u');
  // Urdu keeps its own alef with madda in the phrases as Arabic loses it: both sides go through the same door.
  const same = (source: string) => source.replace(/[أإآ]/g, 'ا');
  return {
    language,
    ask: words(same(p.ask.map((a) => `(?:${a})`).join('|'))),
    bare: p.bare ? new RegExp(`^(?:${same(p.bare)})(?: ?(?:bitte|s il vous plaît|svp|por favor|per favore|alstublieft|graag|пожалуйста|будь ласка|proszę|कृपया|من فضلك|لو سمحت|בבקשה|براہ کرم|plis|please|tolong|谢谢|謝謝|お願いします|부탁합니다|부탁드려요|해주세요|해 주세요))?$`, 'u') : null,
    others: words(same(p.others)),
    own: words(same(p.own)),
    no: p.no ? words(p.no) : null,
  };
});

export interface PersonRequest {
  /** The languages with such a phrase, the likeliest first: "un agente" is Spanish and Italian. */
  languages: string[];
  /** Nothing in it could make it a question about the product, or about somebody else. */
  sure: boolean;
}

/** A message that asks for a person in one of these languages, or null when none of the phrases is in it. */
export function personRequest(text: string): PersonRequest | null {
  const said = plain(text);
  if (!said) return null;
  const languages = RULES.filter((rule) => {
    if (rule.bare?.test(said)) return true;
    if (!rule.ask.test(said) || rule.others.test(said) || rule.own.test(said)) return false;
    // "Not with a bot, with a person" asks for one; "no person, please" does not.
    return !(rule.no?.test(said) && !BOT.test(said));
  }).map((rule) => rule.language);
  return languages.length ? { languages, sure: !UNSURE.test(said) } : null;
}

/** The (first) language a message asks for a person in, or null. */
export function personRequestLanguage(text: string): string | null {
  return personRequest(text)?.languages[0] ?? null;
}
