/**
 * Call Center → Calls and Recordings: the list goes on past its first page,
 * and the search and the filters are the server's, over every call.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, configure, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';

vi.mock('@/hooks/useWorkspace', () => ({ useActiveWorkspace: () => ({ workspace: { id: 'ws-1' }, notFound: false }) }));
vi.mock('@/hooks/useVisitorNetwork', () => ({ useVisitorNetworkBatchBySession: () => ({ data: undefined, isPending: false }) }));
vi.mock('@/hooks/useGeoEnrichmentRealtime', () => ({ useGeoEnrichmentRealtime: () => undefined }));
vi.mock('@/features/visitors/VisitorNetworkCard', () => ({ VisitorNetworkCard: () => null, VisitorNetworkInline: () => null }));

const CallsPage = (await import('@/pages/app/call-center/CallsPage')).default;
const RecordingsPage = (await import('@/pages/app/call-center/RecordingsPage')).default;

// Fifty and a hundred rows take their time to draw on a busy machine.
configure({ asyncUtilTimeout: 10_000 });
vi.setConfig({ testTimeout: 40_000 });

const asked: URLSearchParams[] = [];
let fail = false;
/** The recordings list, when a test names its own. */
let recordings: unknown[] | null = null;
const callRow = (n: number, name = `Guest ${n}`) => ({
  id: `call-${n}`, workspace_id: 'ws-1', state: 'ended', call_type: 'audio', visitor_name: name,
  created_at: new Date(Date.UTC(2026, 11, 1) - n * 60_000).toISOString(), duration_seconds: 60, metadata: {},
});
const recordingRow = (n: number) => ({
  id: `rec-${n}`, call_id: `call-${n}`, recording_type: 'composite', duration_seconds: 5, size_bytes: 10, has_storage: true,
  created_at: '2026-12-01T00:00:00Z', call: { visitor_name: `Guest ${n} ` },
});
const rows = <T,>(make: (n: number) => T, from: number, to: number) => Array.from({ length: to - from }, (_, i) => make(from + i));

beforeEach(() => {
  asked.length = 0; fail = false; recordings = null;
  vi.stubGlobal('fetch', async (input: string) => {
    const url = new URL(input, 'http://panel.test');
    const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    if (url.pathname.endsWith('/capabilities')) return answer({ recording: { enabled_by_platform: true, enabled_by_plan: true } });
    asked.push(url.searchParams);
    if (fail) return answer({ error: 'boom' }, 500);
    const offset = Number(url.searchParams.get('offset') || 0);
    if (url.pathname.endsWith('/recordings') && recordings) return answer({ recordings });
    if (url.pathname.endsWith('/recordings')) return answer({ recordings: offset ? rows(recordingRow, 99, 103) : rows(recordingRow, 0, 100) });
    if (url.searchParams.get('search')) return answer({ calls: [callRow(900, 'Sara Ahmadi')] });
    // A call that started meanwhile moved the rows: the second page repeats the first one's last.
    return answer({ calls: offset ? rows(callRow, 49, 55) : rows(callRow, 0, 50) });
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function mount(page: ReactNode) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter><I18nProvider initialLocale="en" initialTranslations={en}>{page}</I18nProvider></MemoryRouter>
    </QueryClientProvider>,
  );
}
const guests = () => (document.body.textContent?.match(/Guest \d+/g) ?? []).length;
const more = () => screen.queryByText(en.callCenter.common.loadMore);

describe('the call log', () => {
  it('goes on to the older calls, each once, and says what its totals cover', async () => {
    mount(<CallsPage />);
    await waitFor(() => expect(guests()).toBe(50));
    expect(screen.getByText(/totals cover the 50 newest calls/i)).toBeTruthy();
    fireEvent.click(more()!);
    await waitFor(() => expect(guests()).toBe(55));
    expect(asked.at(-1)!.get('offset')).toBe('50');
    expect(more()).toBeNull();
    expect(screen.queryByText(/totals cover/i)).toBeNull();
  });

  it('asks the server for the search and the type', async () => {
    mount(<CallsPage />);
    await waitFor(() => expect(guests()).toBe(50));
    fireEvent.change(screen.getByPlaceholderText(en.callCenter.calls.searchPlaceholder), { target: { value: ' sara ' } });
    await screen.findByText('Sara Ahmadi', {}, { timeout: 10_000 });
    expect(asked.at(-1)!.get('search')).toBe('sara');
    fireEvent.click(screen.getByRole('button', { name: en.callCenter.calls.typeVideo }));
    await waitFor(() => expect(asked.at(-1)!.get('type')).toBe('video'));
    expect(asked.at(-1)!.get('search')).toBe('sara');
  });

  it('the export counts what it exports: the ticked calls on screen', async () => {
    mount(<CallsPage />);
    await waitFor(() => expect(guests()).toBe(50));
    const button = () => screen.getByTitle<HTMLButtonElement>(en.callCenter.calls.exportSelectedZip);
    screen.getAllByRole('checkbox', { name: en.callCenter.calls.selectCallAria }).slice(0, 3).forEach((box) => fireEvent.click(box));
    expect(button().textContent).toContain('(3)');
    const search = screen.getByPlaceholderText(en.callCenter.calls.searchPlaceholder);
    fireEvent.change(search, { target: { value: 'sara' } });
    await screen.findByText('Sara Ahmadi', {}, { timeout: 10_000 });
    expect(button().disabled).toBe(true);
    expect(button().textContent).not.toMatch(/\(\d/);
    fireEvent.click(screen.getByRole('checkbox', { name: en.callCenter.calls.selectCallAria }));
    expect(button().textContent).toContain('(1)');
    fireEvent.change(search, { target: { value: '' } });
    await waitFor(() => expect(button().textContent).toContain('(3)'));
  });

  it('a list that could not be read is not an empty one', async () => {
    fail = true;
    mount(<CallsPage />);
    await screen.findByText(en.callCenter.calls.loadFailed);
    expect(screen.queryByText(en.callCenter.calls.noMatches)).toBeNull();
  });
});

describe('the recordings', () => {
  it('go on past the first hundred', async () => {
    mount(<RecordingsPage />);
    await waitFor(() => expect(guests()).toBe(100));
    fireEvent.click(more()!);
    await waitFor(() => expect(guests()).toBe(103));
    expect(more()).toBeNull();
  });

  it('are sound or picture by their call, whatever the recorder was asked for', async () => {
    const of = (n: number, call_type: string | null, recording_type = 'composite') => (
      { ...recordingRow(n), recording_type, call: { visitor_name: `Guest ${n} `, call_type } });
    recordings = [of(1, 'audio'), of(2, 'video'), of(3, 'video', 'audio_only'), of(4, null)];
    mount(<RecordingsPage />);
    await waitFor(() => expect(guests()).toBe(4));
    const shown = () => document.body.textContent?.match(/Guest \d+/g) ?? [];
    fireEvent.click(screen.getByRole('button', { name: en.callCenter.recordingsPage.filters.audio }));
    expect(shown()).toEqual(['Guest 1', 'Guest 3']);
    expect(screen.queryByText(new RegExp(en.callCenter.recordingTypes.composite))).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: en.callCenter.recordingsPage.filters.video }));
    expect(shown()).toEqual(['Guest 2', 'Guest 4']);
  });
});
