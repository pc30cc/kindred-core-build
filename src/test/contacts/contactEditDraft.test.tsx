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
});
