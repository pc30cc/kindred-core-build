// @vitest-environment node
/** "I am connecting you" in the languages personPromise.ts does not read (docs/visitor-widget/P2E.md §5). */
import { describe, expect, it } from 'vitest';
import { promisesPersonIn, withoutPersonPromise } from '../../../../server/services/ai-agent/actions/personPromiseLanguages';
import { VISITOR_LANGUAGE_IDS, isPackLanguage } from '../../../../shared/visitorLanguages';
import { aiFixedLine } from '../../../../server/services/ai-agent/fixedLines';

const PROMISES: Record<string, string[]> = {
  de: ['Ich verbinde Sie jetzt mit einem Kollegen.', 'Einen Moment, ich leite Ihre Anfrage an unser Team weiter.', 'Sie werden gleich mit einem Mitarbeiter verbunden.', 'Ich habe Ihre Nachricht an einen Mitarbeiter weitergeleitet.'],
  fr: ['Je vous mets en relation avec un conseiller.', 'Je transmets votre demande à notre équipe.', 'Vous allez être mis en relation avec un agent.'],
  es: ['Le paso con un agente ahora mismo.', 'Estoy transfiriéndole a un compañero.', 'Voy a transferirte a un agente.', 'He pasado su caso a nuestro equipo.'],
  it: ['La metto in contatto con un operatore.', 'Ho inoltrato la sua richiesta al nostro team.', 'Ti passo un collega.'],
  'pt-BR': ['Estou transferindo você para um atendente.', 'Vou te transferir para nossa equipe.', 'Já encaminhei sua mensagem para um colega.'],
  nl: ['Ik verbind u nu door met een medewerker.', 'U wordt doorverbonden met een collega.', 'Ik heb uw vraag doorgestuurd naar ons team.'],
  ru: ['Соединяю вас с оператором.', 'Я передала ваш вопрос нашему специалисту.', 'Сейчас переключаю вас на сотрудника.'],
  uk: ['З’єдную вас з оператором.', 'Я передав ваше запитання нашій команді.'],
  pl: ['Łączę z konsultantem.', 'Przekazałem Twoją sprawę naszemu zespołowi.'],
  hi: ['मैं आपको एक एजेंट से जोड़ रहा हूँ।'], ar: ['سأقوم بتحويلك إلى أحد الزملاء.', 'سأحولك إلى موظف.'], he: ['אני מעביר אותך לנציג.'], ur: ['میں آپ کو نمائندے سے ملا رہا ہوں۔'],
  id: ['Saya akan menghubungkan Anda dengan agen kami.'], 'zh-Hans': ['我马上为您转接人工客服。', '正在帮您转接。'], ja: ['担当者におつなぎします。'], ko: ['상담원에게 연결해 드리겠습니다.'],
};
const TRUE: Array<[string, string]> = [
  ['de', 'Soll ich Sie mit einem Kollegen verbinden?'], ['de', 'Wenn Sie möchten, verbinde ich Sie mit einem Mitarbeiter.'], ['de', 'Wir leiten das Paket an DHL weiter.'], ['de', 'Verbinden Sie die Lampe mit dem Netzteil.'], ['de', 'Der Versand dauert 4 bis 6 Tage.'],
  ['fr', 'Si vous le souhaitez, je vous mets en relation avec un conseiller.'], ['fr', 'Vous pouvez parler à un conseiller en semaine.'], ['es', '¿Quiere que le pase con un agente?'], ['es', 'Nuestro equipo atiende de lunes a viernes.'],
  ['it', 'Posso metterla in contatto con un operatore.'], ['pt-BR', 'Se quiser, posso transferir você para um atendente.'], ['nl', 'Zal ik u doorverbinden?'], ['ru', 'Если хотите, соединю вас с оператором.'], ['ru', 'Мы передаём посылку в службу доставки.'],
  ['pl', 'Jeśli chcesz, połączę Cię z konsultantem.'], ['ja', 'ご希望でしたら担当者におつなぎします。'], ['ko', '원하시면 상담원에게 연결해 드리겠습니다.'], ['zh-Hans', '如果需要，我可以为您转接人工客服。'], ['ar', 'إذا أردت، سأحولك إلى موظف.'],
];

describe('a person on the way, in the pack languages', () => {
  it('has every one of them', () => { expect(Object.keys(PROMISES).sort()).toEqual(VISITOR_LANGUAGE_IDS.filter(isPackLanguage).sort()); });
  it.each(Object.entries(PROMISES).flatMap(([id, all]) => all.map((s) => [id, s] as const)))('%s: %s', (id, s) => { expect(promisesPersonIn(s, id)).toBe(true); });
  it.each(TRUE)('no promise, %s: %s', (id, s) => { expect(promisesPersonIn(s, id)).toBe(false); });
  it('takes the sentence and leaves the rest', () => {
    expect(withoutPersonPromise('Der Versand kostet 7,90 €. Ich verbinde Sie jetzt mit einem Kollegen.', 'de', 'X')).toBe('Der Versand kostet 7,90 €.');
    expect(withoutPersonPromise('运费为7.90欧元。我马上为您转接人工客服。', 'zh-Hans', 'X')).toBe('运费为7.90欧元。');
    expect(withoutPersonPromise('Ich verbinde Sie jetzt mit einem Kollegen.', 'de', 'X')).toBe('X');
  });
  it.each(VISITOR_LANGUAGE_IDS.filter(isPackLanguage))('%s: the line said instead is no promise', (id) => {
    for (const key of ['actionNotDone', 'noConfirmed', 'assistFirst'] as const) expect(aiFixedLine(key, id).split(/(?<=[.!?。！？])/u).some((s) => promisesPersonIn(s, id)), key).toBe(false);
  });
});
