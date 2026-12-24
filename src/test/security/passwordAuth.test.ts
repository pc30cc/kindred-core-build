import { describe, expect, it } from 'vitest';
import { hash as argon2Hash } from '@node-rs/argon2';
import {
  hashPassword,
  verifyPassword,
  matchTypedPassword,
  needsRehash,
  InvalidPasswordError,
  CURRENT_PARAMS,
} from '../../../server/services/auth/password';

describe('password.ts — first-party Argon2id password hashing', () => {
  it('hashes a valid password into an argon2id PHC string', async () => {
    const hash = await hashPassword('correct horse battery staple');
    expect(hash).toMatch(/^\$argon2id\$/);
  });

  it('never stores or returns the plaintext password', async () => {
    const password = 'correct horse battery staple';
    const hash = await hashPassword(password);
    expect(hash).not.toContain(password);
  });

  it('verifies the correct password against its own hash', async () => {
    const hash = await hashPassword('correct horse battery staple');
    await expect(verifyPassword(hash, 'correct horse battery staple')).resolves.toBe(true);
  });

  it('rejects an incorrect password against a valid hash', async () => {
    const hash = await hashPassword('correct horse battery staple');
    await expect(verifyPassword(hash, 'wrong password')).resolves.toBe(false);
  });

  it('rejects the empty string as a password on verify (never throws for wrong input)', async () => {
    const hash = await hashPassword('correct horse battery staple');
    await expect(verifyPassword(hash, '')).resolves.toBe(false);
  });

  it('never throws for a malformed/foreign hash — treats it as verification failure', async () => {
    await expect(verifyPassword('not-a-real-hash', 'anything')).resolves.toBe(false);
    await expect(verifyPassword('$2b$10$fakeBcryptHashForTesting', 'anything')).resolves.toBe(false);
  });

  it('rejects passwords shorter than the minimum length', async () => {
    await expect(hashPassword('short1')).rejects.toBeInstanceOf(InvalidPasswordError);
  });

  it('rejects passwords longer than the maximum length', async () => {
    await expect(hashPassword('x'.repeat(600))).rejects.toBeInstanceOf(InvalidPasswordError);
  });

  it('accepts a password at exactly the minimum length', async () => {
    await expect(hashPassword('12345678')).resolves.toMatch(/^\$argon2id\$/);
  });

  it('needsRehash is false for a hash produced with current parameters', async () => {
    const hash = await hashPassword('correct horse battery staple');
    expect(needsRehash(hash)).toBe(false);
  });

  it('needsRehash is true for a non-argon2id (legacy) hash format', () => {
    expect(needsRehash('$2b$10$fakeBcryptHashForTesting')).toBe(true);
    expect(needsRehash('plaintext-or-garbage')).toBe(true);
  });

  it('needsRehash is true when stored params are weaker than current policy', () => {
    const weakerHash = `$argon2id$v=19$m=${CURRENT_PARAMS.memoryCost - 1},t=${CURRENT_PARAMS.timeCost},p=${CURRENT_PARAMS.parallelism}$c29tZXNhbHQ$ZmFrZWhhc2g`;
    expect(needsRehash(weakerHash)).toBe(true);
  });

  it('needsRehash is false when stored params meet or exceed current policy', () => {
    const strongerHash = `$argon2id$v=19$m=${CURRENT_PARAMS.memoryCost * 2},t=${CURRENT_PARAMS.timeCost},p=${CURRENT_PARAMS.parallelism}$c29tZXNhbHQ$ZmFrZWhhc2g`;
    expect(needsRehash(strongerHash)).toBe(false);
  });

  it('produces a different hash each time (random salt) even for the same password', async () => {
    const [a, b] = await Promise.all([
      hashPassword('correct horse battery staple'),
      hashPassword('correct horse battery staple'),
    ]);
    expect(a).not.toBe(b);
  });

  // The same keystrokes open the account wherever the password was set.
  const PERSIAN = 'رمز۱۲۳۴۵۶';
  const rawHash = (stored: string) => argon2Hash(stored, { ...CURRENT_PARAMS });

  it.each([PERSIAN, 'Şifre2026!', 'Pass۱۲۳۴', 'nağme£123'])('a password set on a Persian or Turkish keyboard verifies with the same keystrokes: %s', async (typed) => {
    const hash = await hashPassword(typed);
    await expect(verifyPassword(hash, typed)).resolves.toBe(true);
    await expect(verifyPassword(hash, `${typed}x`)).resolves.toBe(false);
  });

  it('Persian keys are stored as the Latin keys they sit on; a character without one is kept', async () => {
    await expect(verifyPassword(await hashPassword(PERSIAN), 'vlc123456')).resolves.toBe(true);
    await expect(verifyPassword(await hashPassword('Şifre2026!'), 'ifre2026!')).resolves.toBe(false);
  });

  it.each([
    // Invitation, profile and the apps: as typed.
    ['Şifre2026!', 'Şifre2026!'],
    [PERSIAN, PERSIAN],
    ['رمز\u200C۱۲۳۴۵۶', PERSIAN],
    // The web's sign-up and reset: Latin keys, the rest left out.
    ['Şifre2026!', 'ifre2026!'],
    ['Pass\u066C123!', 'Pass123!'],
    [PERSIAN, 'vlc123456'],
  ])('a password stored before that rule still verifies: %s, stored as %s', async (typed, stored) => {
    await expect(verifyPassword(await rawHash(stored), typed)).resolves.toBe(true);
  });

  it('the length counts for what is stored, not for the invisible marks around it', async () => {
    await expect(hashPassword('\u200Fabc\u200E\u200C\u200B12\u200F')).rejects.toBeInstanceOf(InvalidPasswordError);
  });
});

/** The forms and the apps send one password in more than one form: as typed,
 *  or as the Latin keys it was typed on (shared/latinKeyboard.ts). */
describe('password.ts: one password, however it was typed', () => {
  it('accepts the letters of a password kept as its Latin keys', async () => {
    // Set on a form that keeps the Latin keys, typed in an app that sends letters.
    await expect(verifyPassword(await hashPassword('ifre12345'), 'şifre12345')).resolves.toBe(true);
    await expect(verifyPassword(await hashPassword("'bv12345"), 'گذر۱۲۳۴۵')).resolves.toBe(true);
  });

  it('accepts a password kept with its own letters', async () => {
    const hash = await hashPassword('şifre1234');
    await expect(verifyPassword(hash, 'şifre1234')).resolves.toBe(true);
    await expect(verifyPassword(hash, 'sifre1234')).resolves.toBe(false);
    await expect(verifyPassword(hash, 'ifre1234')).resolves.toBe(false);
  });

  it('keeps no invisible mark in a new password, and ignores one in a typed password', async () => {
    const hash = await hashPassword('Pass\u200Fword\u00A012');
    await expect(verifyPassword(hash, 'Password 12')).resolves.toBe(true);
    await expect(verifyPassword(hash, 'Pass\u200Fword\u00A012')).resolves.toBe(true);
  });

  it('counts the length of a new password without its invisible marks', async () => {
    await expect(hashPassword('short1\u200B\u200B')).rejects.toBeInstanceOf(InvalidPasswordError);
  });

  it('names the form that matched, so an upgraded hash keeps the same password', async () => {
    const hash = await hashPassword('ifre12345');
    await expect(matchTypedPassword(hash, 'şifre12345')).resolves.toBe('ifre12345');
    await expect(matchTypedPassword(hash, 'ifre12345')).resolves.toBe('ifre12345');
    await expect(matchTypedPassword(hash, 'wrong password')).resolves.toBeNull();
    // Nothing is left of it on the Latin keys: still only a wrong password.
    await expect(matchTypedPassword(hash, 'şşş')).resolves.toBeNull();
  });
});
