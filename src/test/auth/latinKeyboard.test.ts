/**
 * Text typed on a Persian keyboard layout, read as the same US QWERTY keys
 * (shared/latinKeyboard.ts): e-mail addresses, and the form a password is
 * stored in.
 */
import { describe, expect, it } from 'vitest';
import { canonicalPassword, passwordForms, toLatinKeyboard } from '../../../shared/latinKeyboard';

describe('an e-mail address typed on the Persian layout', () => {
  it('keeps its @: the standard layout has another character on that key', () => {
    expect(toLatinKeyboard('ali\u066Cgmail.com')).toBe('ali@gmail.com');
    expect(toLatinKeyboard('ali@gmail.com')).toBe('ali@gmail.com');
  });

  it('the number row\'s other shifted symbols are their QWERTY ones', () => {
    expect(toLatinKeyboard('\u00F7\u066C\u066B\uFDFC\u066A\u00D7')).toBe('~@#$%^');
  });

  it('what has no Latin key is left out', () => {
    expect(toLatinKeyboard('şal\u200Ci@x.com')).toBe('ali@x.com');
  });
});

describe('a password', () => {
  it('takes the Latin keys and loses nothing that has none', () => {
    expect(canonicalPassword('رمز۱۲۳')).toBe('vlc123');
    expect(canonicalPassword('Şifre123é£😀')).toBe('Şifre123é£😀');
    expect(canonicalPassword('a\u200Bb\u00A0c')).toBe('ab c');
    // A letter typed as two characters is the one letter.
    expect(canonicalPassword('S\u0327ifre')).toBe('Şifre');
  });

  it('is the same after a second pass, so a form that sends it stored changes nothing', () => {
    for (const typed of ['رمز۱۲۳', 'Şifre123é£', 'Pass\u066C1']) {
      expect(canonicalPassword(canonicalPassword(typed))).toBe(canonicalPassword(typed));
    }
  });

  it('in plain ASCII has one form to compare', () => {
    expect(passwordForms('correct horse 1!')).toEqual(['correct horse 1!']);
    expect(passwordForms('Şifre1')).toEqual(['Şifre1', 'ifre1']);
  });
});
