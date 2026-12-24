/**
 * The Inbox's speaker button and the chime tell the same story: this device's
 * choice goes before the account's "Play a sound", and "Pause everything" and
 * quiet hours go before both. Without a choice here the button shows what the
 * account's setting does.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { NotificationPrefs } from '@/lib/notifications-api';
import {
  chimeAllowedByPrefs, setOperatorMessageSoundEnabled, useOperatorMessageSound,
} from '@/features/notifications/operatorMessageSound';

const prefs = (over: Partial<NotificationPrefs>) =>
  ({ disable_all: false, play_sound: true, quiet_hours_enabled: false, ...over }) as NotificationPrefs;

function button(p?: NotificationPrefs) {
  const qc = new QueryClient();
  if (p) qc.setQueryData(['notification-prefs'], { prefs: p });
  const { result } = renderHook(() => useOperatorMessageSound(), {
    wrapper: ({ children }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>,
  });
  return { result, qc };
}
const press = (v: boolean | null) => act(() => setOperatorMessageSoundEnabled(v));

beforeEach(() => localStorage.clear());
afterEach(cleanup);

describe('the operator\'s sound switch', () => {
  it('shows the account\'s setting until something is chosen on this device', () => {
    expect(button().result.current.on).toBe(true);
    expect(button(prefs({ play_sound: false })).result.current.on).toBe(false);
  });

  it('turned on here, rings although the account\'s setting is off', () => {
    const off = prefs({ play_sound: false });
    const { result } = button(off);
    press(true);
    expect(result.current.on).toBe(true);
    expect(chimeAllowedByPrefs(off)).toBe(true);
    press(false);
    expect(result.current.on).toBe(false);
    expect(chimeAllowedByPrefs(prefs({}))).toBe(false);
  });

  it('takes a value stored before the button could overrule the account as no choice', () => {
    localStorage.setItem('operator_message_sound_enabled', '1');
    const off = prefs({ play_sound: false });
    expect(button(off).result.current.on).toBe(false);
    expect(chimeAllowedByPrefs(off)).toBe(false);
  });

  it('follows Settings again once its choice is forgotten', async () => {
    const { result, qc } = button(prefs({}));
    press(true);
    press(null);
    act(() => { qc.setQueryData(['notification-prefs'], { prefs: prefs({ play_sound: false }) }); });
    await waitFor(() => expect(result.current.on).toBe(false));
  });

  it('never rings while everything is paused, or in quiet hours', () => {
    const { result } = button(prefs({ disable_all: true }));
    press(true);
    expect(result.current).toEqual({ on: false, paused: true });
    expect(chimeAllowedByPrefs(prefs({ disable_all: true }))).toBe(false);
    const now = new Date();
    const at = (shift: number) => `${String((now.getHours() + shift + 24) % 24).padStart(2, '0')}:00`;
    expect(chimeAllowedByPrefs(prefs({ quiet_hours_enabled: true, quiet_hours_start: at(-1), quiet_hours_end: at(2) }))).toBe(false);
  });
});
