/**
 * Password hashing — Argon2id via @node-rs/argon2 (prebuilt native binaries,
 * including musl/Alpine — matches this project's Dockerfile.server base
 * image, see SELF_HOST_GUIDE.md). Never invent hashing here; this module is
 * the only place in the codebase allowed to call the underlying library.
 *
 * Parameters follow OWASP's current Argon2id baseline (19 MiB memory,
 * t=2, p=1) — the minimum recommended, not a maximum. `CURRENT_PARAMS` is
 * the single source of truth so `needsRehash` can detect a stored hash that
 * predates a future parameter bump.
 */
import { hash as argon2Hash, verify as argon2Verify } from '@node-rs/argon2';
import { canonicalPassword, passwordForms } from '../../../shared/latinKeyboard.js';

// @node-rs/argon2 exports `Algorithm` as a `const enum`, which this
// project's `isolatedModules` tsconfig setting forbids importing across
// module boundaries (each file must be independently transpilable). Use the
// underlying numeric value directly instead — Argon2id = 2, per
// node_modules/@node-rs/argon2/index.d.ts.
const ARGON2ID = 2;

export const CURRENT_PARAMS = Object.freeze({
  algorithm: ARGON2ID,
  memoryCost: 19456, // 19 MiB
  timeCost: 2,
  parallelism: 1,
});

const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_LENGTH = 512; // reject unreasonable payloads before they ever reach argon2

/** `code` is the refusal for a client to put in its own words; `message` is the English sentence. */
export class InvalidPasswordError extends Error {
  constructor(message: string, readonly code: 'password_invalid' | 'password_too_short' | 'password_too_long') {
    super(message);
  }
}

function assertValidPassword(password: unknown): asserts password is string {
  if (typeof password !== 'string') {
    throw new InvalidPasswordError('Password must be a string', 'password_invalid');
  }
  if (password.length < MIN_PASSWORD_LENGTH) {
    throw new InvalidPasswordError(`Password must be at least ${MIN_PASSWORD_LENGTH} characters`, 'password_too_short');
  }
  if (password.length > MAX_PASSWORD_LENGTH) {
    throw new InvalidPasswordError('Password is too long', 'password_too_long');
  }
}

/**
 * Hash a plaintext password, in its canonical form (shared/latinKeyboard.ts):
 * the one place that decides it, for every screen and app that sets one.
 * Throws InvalidPasswordError for policy violations — never hashes an
 * out-of-policy password.
 */
export async function hashPassword(password: string): Promise<string> {
  assertValidPassword(password);
  const canonical = canonicalPassword(password);
  assertValidPassword(canonical);
  return argon2Hash(canonical, { ...CURRENT_PARAMS });
}

/**
 * The form of a typed password that a stored Argon2 hash was made from, or
 * null when it is wrong. A masked field hides what a keyboard really sent, so
 * a password with characters outside ASCII is compared in each form it may
 * have been stored in (passwordForms); a plain one is compared once. For the
 * caller this is one attempt, whatever the number of forms.
 *
 * Never throws on a wrong password (not a policy check; callers treat null as
 * a verification failure).
 */
export async function matchTypedPassword(hash: string, password: string): Promise<string | null> {
  if (typeof password !== 'string' || password.length === 0 || password.length > MAX_PASSWORD_LENGTH) {
    return null;
  }
  try {
    for (const form of passwordForms(password)) {
      if (await argon2Verify(hash, form)) return form;
    }
  } catch {
    // Malformed/foreign hash format (e.g. a legacy non-argon2 value) —
    // treat as a verification failure, not a crash.
  }
  return null;
}

/** Whether a typed password is the one behind a stored hash (`matchTypedPassword`). */
export async function verifyPassword(hash: string, password: string): Promise<boolean> {
  return (await matchTypedPassword(hash, password)) !== null;
}

/**
 * True if `hash` was produced with weaker-than-current parameters and
 * should be silently rehashed on next successful login. Parses the PHC
 * string format ($argon2id$v=19$m=..,t=..,p=..$...) rather than trusting
 * any out-of-band metadata, so it stays correct even if a caller's
 * `password_algo` column drifts from what was actually stored.
 */
export function needsRehash(hash: string): boolean {
  const m = /^\$argon2id\$v=\d+\$m=(\d+),t=(\d+),p=(\d+)\$/.exec(hash);
  if (!m) return true; // not argon2id at all (e.g. a legacy hash) — always upgrade
  const [, memoryCost, timeCost, parallelism] = m.map(Number) as unknown as [number, number, number, number];
  return (
    memoryCost < CURRENT_PARAMS.memoryCost ||
    timeCost < CURRENT_PARAMS.timeCost ||
    parallelism < CURRENT_PARAMS.parallelism
  );
}
