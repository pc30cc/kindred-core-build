/**
 * The edit dialog while the contact is read again under it: what was typed
 * stays, and a field nobody touched follows the contact, so a save never puts
 * an older value back.
 */
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import type { Contact } from '@/types/models';

vi.mock('@/i18n', () => {
  const i18n = () => ({ t: (k: string) => k, dir: 'ltr' });
  return { useI18n: i18n, useTranslation: i18n };
});

import { ContactEditDialog } from '@/features/contacts/ContactEditDialog';

const contact = (fields: Partial<Contact> = {}) => ({
  id: 'c1', workspace_id: 'w', name: 'Ada', email: null, phone: null, tags: ['vip'], notes: null, metadata: {}, updated_at: '1', ...fields,
}) as unknown as Contact;

const onSave = vi.fn();
const dialog = (c: Contact, open = true) => <ContactEditDialog open={open} onOpenChange={() => undefined} contact={c} onSave={onSave} />;
const notes = () => document.querySelector('textarea')!;
const email = () => document.querySelector<HTMLInputElement>('input[type="email"]')!;

describe('ContactEditDialog', () => {
  it('keeps what was typed when the contact changes, and takes the change where nothing was', () => {
    const { rerender } = render(dialog(contact()));
    fireEvent.change(notes(), { target: { value: 'typed note' } });
    fireEvent.click(document.querySelector('.lucide-x')!.closest('button')!);
    rerender(dialog(contact({ email: 'ada@x.test', tags: ['vip', 'new'], updated_at: '2' })));
    expect(notes().value).toBe('typed note');
    expect(email().value).toBe('ada@x.test');
    fireEvent.click(screen.getByText('contacts.save'));
    expect(onSave).toHaveBeenLastCalledWith({ name: 'Ada', company: '', email: 'ada@x.test', phone: '', tags: [], notes: 'typed note' });
  });

  it('starts from the contact again when it is opened again or for another one', () => {
    const { rerender } = render(dialog(contact()));
    fireEvent.change(notes(), { target: { value: 'typed note' } });
    rerender(dialog(contact({ id: 'c2', name: 'Bob' })));
    expect(notes().value).toBe('');
    fireEvent.change(notes(), { target: { value: 'typed note' } });
    rerender(dialog(contact({ id: 'c2', name: 'Bob' }), false));
    rerender(dialog(contact({ id: 'c2', name: 'Bob' })));
    expect(notes().value).toBe('');
  });

  const tagInput = () => screen.getByPlaceholderText('contacts.tagsPlaceholder') as HTMLInputElement;
  const phone = () => document.querySelectorAll<HTMLInputElement>('input[dir="ltr"]')[1];
  const saved = () => onSave.mock.calls.at(-1)![0];

  it('a comma or semicolon of either keyboard ends a tag and is never part of one', () => {
    render(dialog(contact()));
    const typed = tagInput();
    fireEvent.change(typed, { target: { value: 'عمده' } });
    fireEvent.change(typed, { target: { value: 'عمده،' } });
    expect(typed.value).toBe('');
    // Pasted: what comes after the last mark is still being written.
    fireEvent.change(typed, { target: { value: 'a, b؛ c;d' } });
    expect(typed.value).toBe('d');
    fireEvent.keyDown(typed, { key: 'Enter' });
    fireEvent.change(typed, { target: { value: '،' } });
    fireEvent.change(typed, { target: { value: ' last ' } });
    fireEvent.blur(typed);
    fireEvent.click(screen.getByText('contacts.save'));
    expect(saved().tags).toEqual(['vip', 'عمده', 'a', 'b', 'c', 'd', 'last']);
  });

  it('a phone that cannot be one is said under its field and not saved; the one the contact has is', () => {
    onSave.mockClear();
    render(dialog(contact({ phone: '12' })));
    fireEvent.click(screen.getByText('contacts.save'));
    expect(saved().phone).toBe('12');
    fireEvent.change(phone(), { target: { value: '۱۳' } });
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(screen.getByText('contacts.save'));
    expect(screen.getByRole('alert')).toHaveTextContent('contacts.phoneInvalid');
    expect(onSave).toHaveBeenCalledTimes(1);
    fireEvent.change(phone(), { target: { value: '۰۹۱۲ ۳۴۵ ۶۷۸۹' } });
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(screen.getByText('contacts.save'));
    expect(onSave).toHaveBeenCalledTimes(2);
  });
});
