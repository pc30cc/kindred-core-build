/**
 * An e-mail or a phone the person gave that is not in the contact's own field
 * (another contact holds it, or this one has a confirmed one) is kept in the
 * metadata, and the contact's page shows it, marked as not confirmed.
 *
 * @vitest-environment jsdom
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { Contact } from '@/types/models';
import en from '@/i18n/locales/en';
import fa from '@/i18n/locales/fa';
import tr from '@/i18n/locales/tr';
import { getUnconfirmedIdentifier } from '@/features/contacts/utils';

const DICT = en as unknown as Record<string, Record<string, string>>;
const t = (key: string) => DICT[key.split('.')[0]]?.[key.split('.')[1]] ?? key;
vi.mock('@/i18n', () => ({ useTranslation: () => ({ t, locale: 'en', dir: 'ltr' }) }));

const contact = vi.hoisted(() => ({
  id: 'c-1', workspace_id: 'ws-1', name: 'Sara', email: null as string | null, phone: null as string | null, avatar_url: null, notes: null,
  tags: [], metadata: {} as Record<string, unknown>, created_at: '2026-10-18T10:00:00Z', updated_at: '2026-10-18T10:00:00Z',
}));
vi.mock('@/hooks/useWorkspaceRole', () => ({ useWorkspaceRole: () => ({ data: 'owner' }) }));
vi.mock('@/features/widgetForms/FormAnswersCard', () => ({ FormAnswersCard: () => null }));
vi.mock('@/hooks/useContacts', () => ({
  useContact: () => ({ data: contact, isLoading: false }),
  useContactConversations: () => ({ data: [] }),
}));

const { default: MobileContactDetailPage } = await import('@/mobile/MobileContactDetailPage');
const of = (row: Partial<Contact>, field: 'email' | 'phone') => getUnconfirmedIdentifier({ ...contact, ...row } as unknown as Contact, field);

beforeEach(() => { Object.assign(contact, { email: null, phone: null, metadata: {} }); });

describe('an address the contact gave beside its own', () => {
  it('is the claim, or the other one, that is not in the field already', () => {
    expect(of({}, 'email')).toBeNull();
    expect(of({ metadata: { unverified_email: 'sara@example.com' } }, 'email')).toBe('sara@example.com');
    expect(of({ email: 'Sara@Example.com ', metadata: { unverified_email: 'sara@example.com' } }, 'email')).toBeNull();
    expect(of({ email: 'sara@example.com', metadata: { unverified_email: 'sara@example.com', other_email: 'work@example.com' } }, 'email')).toBe('work@example.com');
    expect(of({ phone: '0912 345 6789', metadata: { unverified_phone: '09123456789' } }, 'phone')).toBeNull();
    expect(of({ metadata: { unverified_phone: null, other_phone: '09123456789' } }, 'phone')).toBe('09123456789');
  });

  it('is shown on the contact with its own label, in the three languages', () => {
    Object.assign(contact, { email: 'sara@example.com', metadata: { other_email: 'shop@example.com', unverified_phone: '09123456789' } });
    const { container } = render(
      <MemoryRouter initialEntries={['/shop/contacts/c-1']}>
        <Routes><Route path="/:slug/contacts/:id" element={<MobileContactDetailPage />} /></Routes>
      </MemoryRouter>,
    );
    for (const text of ['sara@example.com', 'Email (not confirmed)', 'shop@example.com', 'Phone (not confirmed)', '09123456789']) {
      expect(container.textContent).toContain(text);
    }
    for (const dict of [en, fa, tr]) {
      expect(dict.contacts.emailUnconfirmed).toContain(dict.contacts.email);
      expect(dict.contacts.phoneUnconfirmed).toContain(dict.contacts.phone);
    }
  });
});
