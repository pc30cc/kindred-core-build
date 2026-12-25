/**
 * Settings → Availability (PersonalAvailabilityPanel, useAvailabilityDraft):
 * what the screen shows is what the server holds, or what is on its way.
 *
 *   - an edit made while a save travels is kept, and goes out after it;
 *   - a refused save puts the stored value back and reads "Not saved" until
 *     a save goes through;
 *   - a day with an incomplete time, or hours that end before they start,
 *     is not sent, and says so;
 *   - what waits is sent when the page is left, and when the tab closes, by a
 *     request that outlives it;
 *   - a first read that fails is said, with a way to try again.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';

const toast = vi.hoisted(() => vi.fn());
vi.mock('@/hooks/use-toast', () => ({ toast }));

const { PersonalAvailabilityPanel } = await import('@/components/app/widget/PersonalAvailabilityPanel');

type Day = { enabled: boolean; intervals: Array<{ from: string; to: string }> };
type Prefs = Record<string, unknown> & { weekly_schedule: Record<string, Day> };
type Patch = Partial<Prefs>;

const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const server = {
  prefs: {} as Prefs,
  patches: [] as Patch[],
  /** Whether the last save outlives the page. */
  keepalive: undefined as boolean | undefined,
  /** Refuses every save, or every read. */
  refuse: false,
  down: false,
  hold: false,
  held: [] as Array<() => void>,
};
const answer = () => new Response(JSON.stringify({ prefs: server.prefs, status: { state: server.prefs.force_offline ? 'offline' : 'online', reason: '' } }));

async function serve(_url: unknown, init?: RequestInit): Promise<Response> {
  if (init?.method !== 'PATCH') return server.down ? new Response('{}', { status: 500 }) : answer();
  const patch = JSON.parse(String(init.body)) as Patch;
  server.patches.push(patch);
  server.keepalive = init.keepalive;
  let res = new Response('{}', { status: 500 });
  if (!server.refuse) {
    server.prefs = { ...server.prefs, ...patch, weekly_schedule: { ...server.prefs.weekly_schedule, ...patch.weekly_schedule } };
    res = answer();
  }
  if (server.hold) await new Promise<void>((go) => { server.held.push(go); });
  return res;
}

beforeEach(() => {
  toast.mockClear();
  Object.assign(server, {
    prefs: {
      force_offline: false, available_when_using_app: true, schedule_enabled: true, timezone: 'UTC',
      weekly_schedule: Object.fromEntries(DAYS.map((d) => [d, { enabled: true, intervals: [{ from: '09:00', to: '18:00' }] }])),
    },
    patches: [], keepalive: undefined, refuse: false, down: false, hold: false, held: [],
  });
  vi.stubGlobal('fetch', vi.fn(serve));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <I18nProvider initialLocale="en" initialTranslations={en}><PersonalAvailabilityPanel /></I18nProvider>
    </QueryClientProvider>,
  );
}
/** Monday's first interval: [from, to]. */
const times = () => [...document.querySelectorAll<HTMLInputElement>('input[type="time"]')].slice(0, 2);
const type = (which: 0 | 1, value: string) => fireEvent.change(times()[which], { target: { value } });
const shown = () => times().map((el) => el.value);
const monday = (patch?: Patch) => patch?.weekly_schedule?.mon.intervals;
const ready = () => waitFor(() => expect(times()).toHaveLength(2));
const offline = () => screen.getAllByRole('switch')[0];
const header = () => document.querySelector('[data-save-status]')!.textContent;
const sent = (n: number) => waitFor(() => expect(server.patches).toHaveLength(n), { timeout: 3000 });
const release = () => act(async () => { server.hold = false; for (const go of server.held.splice(0)) go(); });

it('says that something was saved only once it was', async () => {
  mount();
  await ready();
  expect(header()).toBe(en.account.savesItself);
  type(0, '10:00');
  await waitFor(() => expect(header()).toBe(en.account.autoSaved), { timeout: 3000 });
});

describe('an edit made while a save travels', () => {
  it('stays on screen, and is what the server ends up with', async () => {
    mount();
    await ready();
    server.hold = true;
    type(0, '10:00');
    await sent(1);
    type(0, '10:30');
    await release();
    expect(shown()).toEqual(['10:30', '18:00']);
    type(1, '19:00');
    await sent(2);
    await waitFor(() => expect(header()).toBe(en.account.autoSaved));
    expect(monday(server.prefs)).toEqual([{ from: '10:30', to: '19:00' }]);
    expect(shown()).toEqual(['10:30', '19:00']);
  });

  it('waits for it: one request at a time, with only what changed', async () => {
    mount();
    await ready();
    server.hold = true;
    type(0, '10:00');
    await sent(1);
    fireEvent.click(offline());
    fireEvent.click(offline());
    await act(async () => { await new Promise((r) => { setTimeout(r, 50); }); });
    expect(server.patches).toHaveLength(1);
    await release();
    await sent(2);
    expect(server.patches[1]).toEqual({ force_offline: false });
  });

  it('times typed one after the other are one save', async () => {
    mount();
    await ready();
    for (const time of ['01:00', '10:00', '10:30']) type(0, time);
    await sent(1);
    expect(monday(server.patches[0])).toEqual([{ from: '10:30', to: '18:00' }]);
  });
});

describe('a refused save', () => {
  it('puts the stored value back and reads "Not saved" until a save goes through', async () => {
    mount();
    await ready();
    server.refuse = true;
    fireEvent.click(offline());
    await sent(1);
    await waitFor(() => expect(header()).toBe(en.widgetPage.save.failed));
    expect(offline().getAttribute('aria-checked')).toBe('false');
    expect(toast).toHaveBeenCalledTimes(1);
    server.refuse = false;
    fireEvent.click(offline());
    await waitFor(() => expect(header()).toBe(en.account.autoSaved));
    expect(offline().getAttribute('aria-checked')).toBe('true');
    expect(server.prefs.force_offline).toBe(true);
  });
});

describe('a day with an incomplete time', () => {
  it('is not sent and says so; the other settings still save', async () => {
    mount();
    await ready();
    type(0, '');
    expect(screen.getByRole('alert').textContent).toBe(en.widgetPage.availability.invalidTime);
    expect(header()).toBe(en.widgetPage.save.failed);
    fireEvent.click(offline());
    await sent(1);
    expect(server.patches[0]).toEqual({ force_offline: true });
    await waitFor(() => expect(offline().getAttribute('aria-checked')).toBe('true'));
    expect(shown()).toEqual(['', '18:00']);
  });

  it('turned off, it drops the half-typed time and is saved', async () => {
    mount();
    await ready();
    type(0, '');
    fireEvent.click(screen.getByRole('button', { name: 'Mon' }));
    await waitFor(() => expect(header()).toBe(en.account.autoSaved));
    expect(server.patches).toEqual([{ weekly_schedule: { mon: { enabled: false, intervals: [] } } }]);
  });
});

it('hours that end before they start wait on the page, with the reason, until fixed', async () => {
  mount();
  await ready();
  type(1, '02:00');
  expect(screen.getByRole('alert').textContent).toBe(en.widgetPage.availability.endAfterStart);
  fireEvent.click(screen.getByRole('button', { name: 'Fri' }));
  await sent(1);
  expect(Object.keys(server.patches[0].weekly_schedule!)).toEqual(['fri']);
  expect(shown()).toEqual(['09:00', '02:00']);
  type(1, '20:00');
  await sent(2);
  await waitFor(() => expect(header()).toBe(en.account.autoSaved));
  expect(monday(server.prefs)).toEqual([{ from: '09:00', to: '20:00' }]);
});

it('what waits is sent when the page is left', async () => {
  const view = mount();
  await ready();
  type(0, '10:00');
  view.unmount();
  await sent(1);
  expect(monday(server.prefs)).toEqual([{ from: '10:00', to: '18:00' }]);
});

it('what waits is sent when the tab closes, by a request that outlives it', async () => {
  mount();
  await ready();
  type(0, '10:00');
  expect(server.patches).toHaveLength(0);
  await act(async () => { window.dispatchEvent(new Event('pagehide')); });
  expect(monday(server.patches[0])).toEqual([{ from: '10:00', to: '18:00' }]);
  expect(server.keepalive).toBe(true);
});

it('a first read that fails is said, and read again on request', async () => {
  server.down = true;
  mount();
  expect((await screen.findByRole('alert')).textContent).toContain(en.availabilityPage.loadError);
  server.down = false;
  fireEvent.click(screen.getByRole('button', { name: en.widgetPage.loadFailed.retry }));
  await ready();
});
