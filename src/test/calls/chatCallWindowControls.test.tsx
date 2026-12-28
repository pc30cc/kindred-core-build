/**
 * The window of a call offered from a chat (FloatingOperatorCallWindow) shows
 * only what such a call can do: a transfer belongs to the call center's own
 * calls (shared/callCenter/entrySources.ts), and the server answers 404 for
 * any other.
 *
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { SCREEN_SHARE_OFF } from '@/features/calls/screenShareSession';

const hangup = vi.fn();
vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => ({ user: { id: 'me' } }) }));
vi.mock('@/features/calls/OperatorCallContext', () => ({
  useOperatorCall: () => ({
    surface: {
      phase: 'connected', channel: 'audio', terminalStatus: null, errorMessage: null, conversationId: 'c1',
      contactName: 'Sara', workspaceId: 'w1', invitation: { id: 'i1', call_session_id: 's1' },
    },
    live: {
      state: 'connected', remote: [], localVideoTrack: null, micEnabled: true, cameraEnabled: false,
      canSwitchCamera: false, switchingCamera: false, toggleMic: vi.fn(), toggleCamera: vi.fn(), switchCamera: vi.fn(),
    },
    // A call that shares no screen, as every one whose token says nothing of it.
    share: { ...SCREEN_SHARE_OFF, start: vi.fn(), stop: vi.fn(), end: vi.fn(), ask: vi.fn() },
    floatingMode: 'expanded', setFloatingMode: vi.fn(), hangup, closeTerminal: vi.fn(), lastEnded: null,
    videoQuality: 'auto', setVideoQuality: vi.fn(),
  }),
}));
const fetched = vi.fn(async () => new Response('{}', { status: 200 }));
vi.stubGlobal('fetch', fetched);

const { FloatingOperatorCallWindow } = await import('@/features/calls/FloatingOperatorCallWindow');
const { I18nProvider } = await import('@/i18n');
const { default: en } = await import('@/i18n/locales/en');

afterEach(cleanup);

describe('the window of a chat call', () => {
  it('has the microphone and the hang-up, and neither a transfer nor a word of a screen', () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <I18nProvider initialLocale="en" initialTranslations={en}>
          <MemoryRouter><FloatingOperatorCallWindow /></MemoryRouter>
        </I18nProvider>
      </QueryClientProvider>,
    );
    expect(screen.getByRole('button', { name: 'Mute microphone' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'End' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /transfer/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /screen|sharing/i })).toBeNull();
    expect(document.body.innerHTML).not.toContain('data-screen-share');
  });
});
