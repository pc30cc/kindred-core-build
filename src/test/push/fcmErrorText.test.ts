/** What of FCM's error answer goes on (server/services/push/fcm.ts): its code and sentence, never another page's markup. */
import { describe, expect, it } from 'vitest';
import { readFcmError } from '../../../server/services/push/fcm';

describe('the error answer of FCM', () => {
  it('is its code and its sentence', () => {
    expect(readFcmError(JSON.stringify({ error: { status: 'NOT_FOUND', message: 'Requested entity was not found.', details: [{ errorCode: 'UNREGISTERED' }] } })))
      .toEqual({ unregistered: true, error: 'UNREGISTERED: Requested entity was not found.' });
  });
  it('markup is not quoted', () => {
    expect(readFcmError('\n<!DOCTYPE html><html><body>Bad gateway</body></html>')).toEqual({ unregistered: false, error: 'unreadable_answer' });
  });
});
