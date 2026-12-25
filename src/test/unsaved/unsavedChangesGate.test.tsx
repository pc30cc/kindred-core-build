/**
 * A page with unsaved changes is not left without a question: not by the menu,
 * not by the browser's Back, not by closing the tab. Staying keeps the page
 * and its text; a page with nothing unsaved, a redirect of the panel's own and
 * a change of the same page's address are never held.
 *
 * @vitest-environment jsdom
 */
import { useEffect, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { BrowserRouter, Link, Navigate, Route, Routes, useNavigate, useSearchParams } from 'react-router-dom';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';
import { UnsavedChangesGate } from '@/features/unsaved/UnsavedChangesGate';
import { leaveFreely, sameInput, useUnsavedChanges } from '@/features/unsaved/unsavedChanges';
import { AuthContextProvider, useAuth } from '@/features/auth/AuthContext';
import type { AuthProvider } from '@/types/providers';
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from '@/components/ui/dialog';

let signOut: () => void = () => {};

function Editor() {
  const [text, setText] = useState('');
  const [, setSearch] = useSearchParams();
  const navigate = useNavigate();
  const saved = useUnsavedChanges(text !== '');
  const [out, setOut] = useState(false);
  useEffect(() => { signOut = () => setOut(true); }, []);
  if (out) return <Navigate to="/login" replace />;
  return (
    <>
      <input aria-label="text" value={text} onChange={(e) => setText(e.target.value)} />
      <button onClick={() => setSearch({ tab: 'two' })}>tab two</button>
      <button onClick={() => { saved(); navigate('/list'); }}>save</button>
    </>
  );
}

/** A menu in a layer of its own, as the alerts: it closes as it navigates and gives the focus back to its button. */
function LayerMenu() {
  const [open, setOpen] = useState(false);
  const navigate = useNavigate();
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger>alerts</DialogTrigger>
      <DialogContent aria-describedby={undefined}>
        <DialogTitle>the alerts</DialogTitle>
        <button onClick={() => { setOpen(false); navigate('/list'); }}>alerts: list</button>
      </DialogContent>
    </Dialog>
  );
}

const show = async () => {
  render(
    <I18nProvider initialLocale="en" initialTranslations={en}>
      <BrowserRouter>
        <UnsavedChangesGate>
          <Link to="/list">menu: list</Link>
          <Link to="/editor">menu: editor</Link>
          <LayerMenu />
          <Routes>
            <Route path="/list" element={<p>the list</p>} />
            <Route path="/editor" element={<Editor />} />
            <Route path="/login" element={<p>sign in</p>} />
          </Routes>
        </UnsavedChangesGate>
      </BrowserRouter>
    </I18nProvider>,
  );
  fireEvent.click(screen.getByText('menu: editor'));
  await screen.findByLabelText('text');
};
const type = () => fireEvent.change(screen.getByLabelText('text'), { target: { value: 'an article' } });
const question = () => screen.queryByRole('alertdialog');
/** The browser refuses to close the tab without asking. */
const asksOnClose = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));

describe('leaving a page with unsaved changes', () => {
  beforeEach(() => { window.history.replaceState(null, '', '/list'); });
  afterEach(() => leaveFreely());

  it('lets a page go that holds nothing unsaved', async () => {
    await show();
    expect(asksOnClose()).toBe(false);
    fireEvent.click(screen.getByText('menu: list'));
    expect(await screen.findByText('the list')).toBeTruthy();
    expect(question()).toBeNull();
  });

  it('asks before a menu item, and staying keeps the text', async () => {
    await show();
    type();
    expect(asksOnClose()).toBe(true);
    fireEvent.click(screen.getByText('menu: list'));
    expect(question()).toBeTruthy();
    fireEvent.click(screen.getByText(en.common.unsavedStay));
    await waitFor(() => expect(question()).toBeNull());
    expect((screen.getByLabelText('text') as HTMLInputElement).value).toBe('an article');
    expect(window.location.pathname).toBe('/editor');

    fireEvent.click(screen.getByText('menu: list'));
    fireEvent.click(screen.getByText(en.common.unsavedLeave));
    expect(await screen.findByText('the list')).toBeTruthy();
    expect(window.location.pathname).toBe('/list');
    expect(asksOnClose()).toBe(false);
  });

  it('keeps the question while the menu it came from closes; a touch elsewhere means staying', async () => {
    await show();
    type();
    fireEvent.click(screen.getByText('alerts'));
    fireEvent.click(await screen.findByText('alerts: list'));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByText('alerts')));
    expect(question()).toBeTruthy();

    fireEvent.pointerDown(screen.getByLabelText('text'));
    await waitFor(() => expect(question()).toBeNull());
    expect(window.location.pathname).toBe('/editor');
  });

  it('asks on Back too, with the address put back', async () => {
    await show();
    type();
    act(() => window.history.back());
    await waitFor(() => expect(question()).toBeTruthy());
    await waitFor(() => expect(window.location.pathname).toBe('/editor'));
    expect((screen.getByLabelText('text') as HTMLInputElement).value).toBe('an article');
    fireEvent.click(screen.getByText(en.common.unsavedStay));
    await waitFor(() => expect(question()).toBeNull());

    act(() => window.history.back());
    await waitFor(() => expect(question()).toBeTruthy());
    await waitFor(() => expect(window.location.pathname).toBe('/editor'));
    fireEvent.click(screen.getByText(en.common.unsavedLeave));
    expect(await screen.findByText('the list')).toBeTruthy();
    expect(question()).toBeNull();
  });

  it('does not hold a save, a tab of the same page, a redirect of the panel or a change of session', async () => {
    await show();
    type();
    fireEvent.click(screen.getByText('tab two'));
    expect(question()).toBeNull();
    expect(window.location.search).toBe('?tab=two');

    act(() => leaveFreely());
    expect(asksOnClose()).toBe(false);

    fireEvent.change(screen.getByLabelText('text'), { target: { value: '' } });
    type();
    expect(asksOnClose()).toBe(true);
    fireEvent.click(screen.getByText('save'));
    expect(await screen.findByText('the list')).toBeTruthy();

    fireEvent.click(screen.getByText('menu: editor'));
    await screen.findByLabelText('text');
    type();
    act(() => signOut());
    expect(await screen.findByText('sign in')).toBeTruthy();
    expect(question()).toBeNull();
  });

  it('asks before a sign-out by hand, and not when the session ends elsewhere', async () => {
    let ended: (s: null) => void = () => {};
    const provider = {
      getSession: async () => ({ user: { id: 'u1', email: 'a@example.com' } }),
      onAuthStateChange: (cb: (s: null) => void) => { ended = cb; return () => {}; },
      signOut: vi.fn(async () => ({ error: null })),
      signUp: vi.fn(), signIn: vi.fn(), resetPasswordRequest: vi.fn(), updatePassword: vi.fn(),
    };
    function Panel() {
      const { user, signOut: out, isLoading } = useAuth();
      const [text, setText] = useState('');
      useUnsavedChanges(!!user && text !== '');
      if (isLoading) return null;
      if (!user) return <p>signed out</p>;
      return <><input aria-label="text" value={text} onChange={(e) => setText(e.target.value)} /><button onClick={() => { void out(); }}>sign out</button></>;
    }
    const panel = () => render(
      <I18nProvider initialLocale="en" initialTranslations={en}>
        <AuthContextProvider provider={provider as unknown as AuthProvider}>
          <BrowserRouter><UnsavedChangesGate><Panel /></UnsavedChangesGate></BrowserRouter>
        </AuthContextProvider>
      </I18nProvider>,
    );
    const first = panel();
    await screen.findByLabelText('text');
    type();
    fireEvent.click(screen.getByText('sign out'));
    expect(question()).toBeTruthy();
    fireEvent.click(screen.getByText(en.common.unsavedStay));
    expect(provider.signOut).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('sign out'));
    fireEvent.click(screen.getByText(en.common.unsavedLeave));
    expect(await screen.findByText('signed out')).toBeTruthy();
    expect(provider.signOut).toHaveBeenCalledTimes(1);
    first.unmount();

    panel();
    await screen.findByLabelText('text');
    type();
    act(() => ended(null));
    expect(await screen.findByText('signed out')).toBeTruthy();
    expect(question()).toBeNull();
  });
});

describe('what counts as a change', () => {
  it('a field emptied again is one that never had a value, at any depth', () => {
    expect(sameInput('', null)).toBe(true);
    expect(sameInput({ a: 1, title: '' }, { a: 1 })).toBe(true);
    expect(sameInput({ fa: { title: '' } }, null)).toBe(true);
    expect(sameInput({ b: 2, a: 1 }, { a: 1, b: 2 })).toBe(true);
    expect(sameInput({ on: false }, {})).toBe(false);
    expect(sameInput([], null)).toBe(false);
    expect(sameInput('', 0)).toBe(false);
    expect(sameInput('a', '')).toBe(false);
  });
});
