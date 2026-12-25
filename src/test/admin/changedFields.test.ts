/**
 * What the change trail keeps of a save (server/services/auditLog.ts): the
 * fields that moved, old and new, and never a credential.
 */
import { describe, expect, it } from 'vitest';
import { changedFields } from '../../../server/services/auditLog.js';

describe('the changed fields of a save', () => {
  it('are the ones that moved, inside an object too, whatever the order of its keys', () => {
    expect(changedFields(
      { name: 'Pro', limits: { a: 1, b: 2 }, packs: [{ id: 'x', price: 5 }] },
      { packs: [{ price: 5, id: 'x' }], limits: { b: 3, a: 1 }, name: 'Pro' },
    )).toEqual({ old_value: { limits: { b: 2 } }, new_value: { limits: { b: 3 } } });
  });

  it('say an added field has no old value and a removed one no new value', () => {
    expect(changedFields({ limits: { a: 1 } }, { limits: { b: 2 } })).toEqual({ old_value: { limits: { a: 1 } }, new_value: { limits: { b: 2 } } });
    expect(changedFields(null, { on: true })).toEqual({ old_value: {}, new_value: { on: true } });
  });

  it('are none when nothing moved; empty and missing are the same', () => {
    expect(changedFields({ a: null, limits: {} }, { limits: {} })).toBeNull();
    expect(changedFields(undefined, undefined)).toBeNull();
  });

  it('name a credential without its value, at any depth, set, changed or removed', () => {
    const result = changedFields(
      { api_key: 'old-key-1', config: { merchant_id: 'old-merchant' }, webhook_secret: 'gone-secret', host: 'a' },
      { api_key: 'new-key-1', config: { merchant_id: 'new-merchant', service: { private_key: 'fresh-key' } }, host: 'b', url: 'redis://u:p4ss@host' },
    );
    expect(result).toEqual({
      old_value: { host: 'a' },
      new_value: { api_key: 'changed', config: { merchant_id: 'changed', service: { private_key: 'changed' } }, webhook_secret: 'changed', host: 'b', url: 'changed' },
    });
    expect(JSON.stringify(changedFields({}, { accounts: [{ label: 'x', api_key: 'in-a-list' }] }))).not.toContain('in-a-list');
  });
});
