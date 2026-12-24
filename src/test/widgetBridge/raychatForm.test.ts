import { describe, expect, it } from 'vitest';
import { raychatFieldValue } from '../../../worker/widget-bridge/adapters';

const identity = { name: 'WebYar', email: 'hello@example.com', phone: '09120000000' };

// Labels and types of live Raychat forms (2026-12-23).
describe('Raychat pre-chat form', () => {
  it.each([
    ['نام و نام خانوادگی text', identity.name],
    ['نام مجموعه string', identity.name],
    ['شماره همراه tel', identity.phone],
    ['شماره موبایل number', identity.phone],
    ['ایمیل Email', identity.email],
    ['استان string', '-'],
    ['مقصد سفر string', '-'],
  ])('answers «%s»', (hint, value) => expect(raychatFieldValue(hint, identity)).toBe(value));

  it('types digits only into a number field', () => {
    expect(raychatFieldValue('کد سفارش number', identity, 'number')).toBe('0');
    expect(raychatFieldValue('شماره تماس number', { ...identity, phone: '+98 912 000 0000' }, 'number')).toBe('989120000000');
    expect(raychatFieldValue('شماره تماس number', { ...identity, phone: '' }, 'number')).toBe('');
  });

  it('has no answer when the identity lacks the value', () => {
    expect(raychatFieldValue('شماره موبایل', { ...identity, phone: '' })).toBe('');
  });
});
