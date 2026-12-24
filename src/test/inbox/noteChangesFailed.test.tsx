/**
 * An internal note's edit or deletion that the server refuses says so, and
 * the edited text stays in its editor.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const toastSpy = vi.hoisted(() => vi.fn());
vi.mock('@/hooks/use-toast', () => ({ toast: toastSpy }));
vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => ({ user: { id: 'me' } }) }));

const { NotesSection } = await import('@/components/inbox/NotesSection');

let refuse = true;
beforeEach(async () => {
  refuse = true;
  toastSpy.mockClear();
  const note = { id: 'n1', author_id: 'me', body: 'old text', created_at: '2026-10-25T08:00:00Z', updated_at: '2026-10-25T08:00:00Z' };
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method && init.method !== 'GET' && refuse) return new Response(JSON.stringify({ error: 'Internal error' }), { status: 500 });
    return new Response(JSON.stringify({ notes: [note], note }), { status: 200 });
  }));
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <NotesSection conversationId="A" workspaceId="ws-1" currentUserId="me" t={(k) => k} />
    </QueryClientProvider>,
  );
  await screen.findByText('old text');
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('an edit that was not saved stays in the editor and says so', async () => {
  fireEvent.click(screen.getByLabelText('inbox.editNote'));
  fireEvent.change(screen.getByDisplayValue('old text'), { target: { value: 'new text' } });
  await act(async () => { fireEvent.click(screen.getByText('common.save')); });
  await waitFor(() => expect(toastSpy).toHaveBeenCalledWith({ title: 'inbox.noteUpdateFailed', variant: 'destructive' }));
  expect(screen.getByDisplayValue('new text')).toBeTruthy();
  refuse = false;
  await act(async () => { fireEvent.click(screen.getByText('common.save')); });
  await waitFor(() => expect(screen.queryByDisplayValue('new text')).toBeNull());
  expect(toastSpy).toHaveBeenCalledTimes(1);
});

it('a note that was not deleted says so', async () => {
  await act(async () => { fireEvent.click(screen.getByLabelText('inbox.deleteNote')); });
  await waitFor(() => expect(toastSpy).toHaveBeenCalledWith({ title: 'inbox.noteDeleteFailed', variant: 'destructive' }));
  expect(screen.getByText('old text')).toBeTruthy();
});
