/**
 * Small words of the panel in its own language: a file's size, the tags the
 * server puts on a conversation, a sheet's close button. And a contact edited
 * anywhere is read again where the Inbox shows it.
 *
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, renderHook, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';

vi.mock('@/i18n', () => ({
  useTranslation: () => ({ t: (k: string) => (k === 'common.close' ? 'بستن' : k), dir: 'rtl', locale: 'fa' }),
  useI18n: () => ({ t: (k: string) => k, dir: 'rtl', locale: 'fa' }),
}));
vi.mock('@/lib/contacts-api', () => ({ contactsApi: { update: async () => ({}) } }));

const { humanSize } = await import('@/components/inbox/MessageAttachmentView');
const { tagLabel } = await import('@/lib/conversationTags');
const { Sheet, SheetContent, SheetTitle } = await import('@/components/ui/sheet');
const { Dialog, DialogContent, DialogTitle } = await import('@/components/ui/dialog');
const { useUpdateContact } = await import('@/hooks/useContacts');

afterEach(() => cleanup());

describe('words in the panel\'s language', () => {
  it('a file size', () => {
    expect(humanSize(500, 'fa')).toBe('500 بایت');
    expect(humanSize(2048, 'fa')).toBe('2 کیلوبایت');
    expect(humanSize(25 * 1024 * 1024, 'fa')).toBe('25 مگابایت');
    expect(humanSize(1.5 * 1024 * 1024, 'tr')).toBe('1.5 MB');
  });

  it('a tag of the server has a name, a tag of the team is as they wrote it', () => {
    const t = (k: string) => `<${k}>`;
    expect(tagLabel('offline', t)).toBe('<inbox.tagOffline>');
    expect(tagLabel('over_quota', t)).toBe('<inbox.tagOverQuota>');
    expect(tagLabel('VIP', t)).toBe('VIP');
    expect(tagLabel('constructor', t)).toBe('constructor');
  });

  it('the close button of a sheet and a dialog', () => {
    render(<Sheet open><SheetContent aria-describedby={undefined}><SheetTitle>x</SheetTitle></SheetContent></Sheet>);
    expect(screen.getByRole('button', { name: 'بستن' })).toBeTruthy();
    cleanup();
    render(<Dialog open><DialogContent aria-describedby={undefined}><DialogTitle>x</DialogTitle></DialogContent></Dialog>);
    expect(screen.getByRole('button', { name: 'بستن' })).toBeTruthy();
  });
});

it('a contact that was edited is read again in the Inbox too', async () => {
  const qc = new QueryClient();
  const spy = vi.spyOn(qc, 'invalidateQueries');
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
  const { result } = renderHook(() => useUpdateContact(), { wrapper });
  await act(async () => { await result.current.mutateAsync({ id: 'c1', name: 'New name' }); });
  expect(spy).toHaveBeenCalledWith({ queryKey: ['conversations'] });
});
