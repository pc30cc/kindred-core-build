/**
 * Account → Availability (src/components/app/widget/PersonalAvailabilityPanel.tsx),
 * R-07 on the web: the switch stored as `available_when_using_app` is
 * labelled for what it does — "Show me as available to visitors"; off makes
 * the operator invisible (no visitor sees them, no chat is given to them)
 * whatever the schedule says — not "Set me available when using the app".
 * The banner shows the server's status (the widget's own resolver, tested in
 * routingPanelServer.test.ts) and says when chats are given automatically.
 * The time zone field shows the operator's zone, listed or not.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nProvider } from '@/i18n';
import fa from '@/i18n/locales/fa';

vi.mock('@/hooks/use-toast', () => ({ toast: vi.fn() }));

const { PersonalAvailabilityPanel } = await import('@/components/app/widget/PersonalAvailabilityPanel');

const WEEK = Object.fromEntries(
  ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((d) => [d, { enabled: true, intervals: [{ from: '09:00', to: '18:00' }] }]),
);

let prefs: Record<string, unknown>;
let patches: Array<Record<string, unknown>>;

beforeEach(() => {
  prefs = { force_offline: false, available_when_using_app: false, schedule_enabled: true, timezone: 'UTC', weekly_schedule: WEEK };
  patches = [];
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method === 'PATCH') {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      patches.push(body);
      const week = { ...(prefs.weekly_schedule as object), ...(body.weekly_schedule as object | undefined) };
      prefs = { ...prefs, ...body, weekly_schedule: week };
    }
    const online = prefs.available_when_using_app === true && prefs.force_offline !== true;
    return new Response(JSON.stringify({
      prefs,
      status: online
        ? { state: 'online', reason: 'within_schedule' }
        : { state: 'offline', reason: 'unavailable_when_using_app' },
    }), { status: 200 });
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function mount(locale?: 'fa') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <I18nProvider {...(locale ? { initialLocale: locale, initialTranslations: fa } : {})}>
        <PersonalAvailabilityPanel />
      </I18nProvider>
    </QueryClientProvider>,
  );
}

describe('PersonalAvailabilityPanel — hours that end before they start', () => {
  const monday = () => {
    const [from, to] = Array.from(document.querySelectorAll<HTMLInputElement>('input[type="time"]'));
    return { from, to };
  };

  it('stay on the page with the reason, are not sent, and are saved once fixed', async () => {
    prefs = { ...prefs, available_when_using_app: true };
    await mount();
    await screen.findByText('Show me as available to visitors');
    expect(screen.queryByRole('alert')).toBeNull();

    fireEvent.change(monday().to, { target: { value: '02:00' } });
    expect((await screen.findByRole('alert')).textContent).toContain('End time must be after start time');
    expect(patches).toEqual([]);

    // Another day's save does not take the unfinished hours off the page.
    fireEvent.click(screen.getByRole('button', { name: 'Fri' }));
    await waitFor(() => expect(patches).toHaveLength(1));
    expect(Object.keys(patches[0].weekly_schedule as object)).toEqual(['fri']);
    expect(monday().to.value).toBe('02:00');

    fireEvent.change(monday().to, { target: { value: '23:59' } });
    await waitFor(() => expect(patches).toHaveLength(2));
    expect(patches[1]).toEqual({ weekly_schedule: { mon: { enabled: true, intervals: [{ from: '09:00', to: '23:59' }] } } });
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  }, 60_000);

  it('a save tells the server the language and zone the page was shown in', async () => {
    await mount();
    const label = await screen.findByText('Enable availability schedule');
    fireEvent.click(label.closest('div.flex')!.querySelector('[role="switch"]') as HTMLButtonElement);
    await waitFor(() => expect(patches).toEqual([{ schedule_enabled: false }]));
    const call = vi.mocked(fetch).mock.calls.find(([, init]) => init?.method === 'PATCH')!;
    const query = new URL(String(call[0]), 'http://x').searchParams;
    expect(query.get('locale')).toBe('en');
    expect(query.get('tz')).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
  });
});

describe('PersonalAvailabilityPanel — R-07', () => {
  it('the switch says what it does, and the banner follows the server', async () => {
    await mount();
    const label = await screen.findByText('Show me as available to visitors');
    expect(screen.queryByText('Set me available when using the app')).toBeNull();
    const row = label.closest('div.flex') as HTMLElement;
    expect(row.textContent).toContain('Off: you are invisible');
    const sw = row.querySelector('[role="switch"]') as HTMLButtonElement;
    expect(sw.getAttribute('aria-checked')).toBe('false');
    // Off within the schedule: the banner says Offline, as visitors see it.
    expect(screen.getByText('Offline')).toBeTruthy();
    expect(document.querySelector('[data-availability-routing-note]')!.textContent)
      .toContain('only while you are shown as available here');

    fireEvent.click(sw);
    await waitFor(() => expect(patches).toEqual([{ available_when_using_app: true }]));
    await screen.findByText('Online');
  });

  it('an operator away by their own choice (R-26) is told so, and where to change it', async () => {
    prefs = { ...prefs, available_when_using_app: true, manual_away: true };
    await mount();
    await screen.findByText('Show me as available to visitors');
    expect(document.querySelector('[data-availability-manual-away]')!.textContent).toContain('You chose Away from desk in your account menu');
    cleanup();
    prefs = { ...prefs, manual_away: false };
    await mount();
    await screen.findByText('Show me as available to visitors');
    expect(document.querySelector('[data-availability-manual-away]')).toBeNull();
  });

  it.each(['UTC', 'Asia/Baku'])('the time zone saved is the one shown: %s', async (timezone) => {
    prefs = { ...prefs, timezone };
    await mount();
    await screen.findByText('Show me as available to visitors');
    const field = screen.getAllByRole('combobox').map((el) => el.textContent || '');
    expect(field.join('')).toContain(timezone === 'UTC' ? 'Coordinated Universal Time' : 'Azerbaijan');
  });

  it('in Persian', async () => {
    await mount('fa');
    expect(await screen.findByText('برای بازدیدکنندگان در دسترس نشانم بده')).toBeTruthy();
    expect(screen.queryByText('وقتی از برنامه استفاده می‌کنم، در دسترس باشم')).toBeNull();
  });
});
