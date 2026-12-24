// @vitest-environment node
/**
 * What FCM's refusal says about the phone (server/services/push/fcm.ts).
 *
 * `unregistered` turns the device off until its app registers again, so only
 * an answer about the device's address may say it: UNREGISTERED, or an
 * INVALID_ARGUMENT that names `message.token`. A message Google finds too
 * large, a wrong field or a wrong project says nothing about the phone.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { generateKeyPairSync } from 'node:crypto';
import { resetFcmCredentialCache, sendFcmData } from '../../../server/services/push/fcm';

const { privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});

const fcmError = (code: number, status: string, message: string, details: unknown[] = []) =>
  [code, JSON.stringify({ error: { code, status, message, details } })] as const;
const FCM = 'type.googleapis.com/google.firebase.fcm.v1.FcmError';
const BAD = 'type.googleapis.com/google.rpc.BadRequest';

let answer: readonly [number, string];
const send = () => sendFcmData({ token: 'tok', data: { a: 'b' }, ttlSeconds: 30 });

beforeEach(() => {
  vi.stubEnv('FIREBASE_SERVICE_ACCOUNT_JSON', JSON.stringify({ project_id: 'p', client_email: 'push@p.test', private_key: privateKey }));
  resetFcmCredentialCache();
  vi.stubGlobal('fetch', vi.fn(async (url: string) =>
    String(url).includes('oauth2')
      ? new Response(JSON.stringify({ access_token: 't', expires_in: 3600 }))
      : new Response(answer[1], { status: answer[0] })));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  resetFcmCredentialCache();
});

describe('an FCM refusal', () => {
  it.each([
    ['UNREGISTERED', fcmError(404, 'NOT_FOUND', 'Requested entity was not found.', [{ '@type': FCM, errorCode: 'UNREGISTERED' }])],
    ['a violation of message.token', fcmError(400, 'INVALID_ARGUMENT', 'Request contains an invalid argument.', [
      { '@type': FCM, errorCode: 'INVALID_ARGUMENT' },
      { '@type': BAD, fieldViolations: [{ field: 'message.token', description: 'Invalid registration token' }] },
    ])],
    ['a token that is not one', fcmError(400, 'INVALID_ARGUMENT', 'The registration token is not a valid FCM registration token')],
  ])('%s: the address is dead', async (_name, given) => {
    answer = given;
    expect(await send()).toMatchObject({ ok: false, unregistered: true, status: given[0] });
  });

  it.each([
    ['a message too large', fcmError(400, 'INVALID_ARGUMENT', 'Android message is too big', [{ '@type': FCM, errorCode: 'INVALID_ARGUMENT' }])],
    ['another field', fcmError(400, 'INVALID_ARGUMENT', 'Invalid value', [{ '@type': BAD, fieldViolations: [{ field: 'message.notification.body' }] }])],
    ['a project that is not there', fcmError(404, 'NOT_FOUND', 'Requested entity was not found.')],
    ['a page that is not FCM\'s', [404, '<html>NOT_FOUND</html>'] as const],
    ['a quota', fcmError(429, 'RESOURCE_EXHAUSTED', 'Quota exceeded', [{ '@type': FCM, errorCode: 'QUOTA_EXCEEDED' }])],
  ])('%s: a plain failure, the phone stays on', async (_name, given) => {
    answer = given;
    expect(await send()).toMatchObject({ ok: false, unregistered: false, status: given[0] });
  });

  it('says why in one short line', async () => {
    answer = fcmError(400, 'INVALID_ARGUMENT', 'Android message is too big', [{ '@type': FCM, errorCode: 'INVALID_ARGUMENT' }]);
    expect((await send()).error).toBe('INVALID_ARGUMENT: Android message is too big');
  });
});
