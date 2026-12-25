/**
 * What only the nine European packs have to keep (docs/visitor-widget/P2A.md
 * §4.6 and §4.7): the visitor is addressed politely and never by gender, and
 * one thing has one name everywhere in a pack. The rules every pack shares are
 * visitorPacks.test.ts's.
 *
 * @vitest-environment node
 */
import { describe, expect, it } from 'vitest';
import { readPack } from '../../../scripts/build/widgetLocales.mjs';
import { PACK_SECTIONS, type VisitorLanguagePackFile } from '../../../shared/visitorLanguagePack';

/** Whole words, in any script (`\b` knows Latin letters without accents only). */
const word = (list: string) => new RegExp(`(?<![\\p{L}\\p{M}])(?:${list})(?![\\p{L}\\p{M}])`, 'iu');

/**
 * The familiar "you" of each language, which a pack never uses. Polish has no
 * polite form that fits a button: like other software it uses the plain
 * imperative, so there the words that would name the visitor's gender are
 * refused instead.
 */
const FAMILIAR: Record<string, RegExp> = {
  de: word('du|dich|dir|dein|deine|deinen|deiner|deinem|deines'),
  fr: word('tu|toi|ton|ta|tes'),
  es: word('tú|tu|tus|te|ti|contigo|vosotros|puedes|quieres|tienes|escribe|introduce'),
  it: word('tu|ti|te|tuo|tua|tuoi|tue|puoi|vuoi|hai'),
  'pt-BR': word('tu|te|teu|tua|teus|tuas|vós'),
  nl: word('je|jij|jou|jouw|jullie'),
  pl: word('pan|pani|panu|pana|dołączyłeś|dołączyłaś|odrzuciłeś|odrzuciłaś|zakończyłeś|zakończyłaś'),
  ru: word('ты|тебя|тебе|твой|твоя|твоё|твои'),
  uk: word('ти|тебе|тобі|твій|твоя|твоє|твої'),
};

/** Words that must read the same wherever the widget says the same thing. */
const SAME: [string, string][] = [
  ['core.csAudioCall', 'call.voice_call'],
  ['core.csVideoCall', 'call.video_call'],
  ['core.operator', 'call.operator_label'],
  ['core.support', 'call.support'],
  ['core.email', 'call.email'],
  ['core.close', 'call.close'],
  ['core.you', 'call.you'],
  ['core.dayToday', 'call.today'],
  ['core.csHangup', 'call.end_call'],
  ['core.availOnline', 'server.availOnline'],
  ['core.availOffline', 'server.availOffline'],
  ['core.availOnline', 't2.on'],
  ['core.csPeerLeft', 'call.operator_left'],
  ['core.invalidEmail', 'call.err_email'],
  ['core.wyPastConversations', 't1.all'],
  ['core.wyPastConversations', 't2.past'],
  ['t1x.csatTranscript', 't2x.csatTranscript'],
];

describe.each(Object.keys(FAMILIAR))('%s', (id) => {
  const pack = readPack(id) as VisitorLanguagePackFile;
  const text = (at: string) => {
    const [section, key] = at.split('.') as [(typeof PACK_SECTIONS)[number], string];
    return pack[section][key];
  };
  const all = PACK_SECTIONS.flatMap((s) => Object.entries(pack[s]).map(([key, value]) => [`${s}.${key}`, value] as const));

  it('addresses the visitor politely', () => {
    expect(all.filter(([, value]) => FAMILIAR[id].test(value))).toEqual([]);
  });

  it('gives one thing one name', () => {
    expect(SAME.filter(([a, b]) => text(a) !== text(b)).map(([a, b]) => `${a} "${text(a)}" / ${b} "${text(b)}"`)).toEqual([]);
  });

  it('writes an apostrophe as the typographic sign', () => {
    expect(all.filter(([, value]) => /['"`]/.test(value))).toEqual([]);
  });
});
