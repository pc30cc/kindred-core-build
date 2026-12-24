/**
 * The SPA help center while its server does not answer (src/lib/kb-api.ts,
 * src/pages/public/kb/*): a failed read is said, with a button that asks
 * again, and the address stays; only a 404 is a missing article or category.
 * The host probe is asked again after it failed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';

vi.mock('@/lib/seoHead', () => ({ applySeoHead: () => {}, clearSeoHead: () => {} }));
// The head's own test: helpCenterSpaBrandHead.test.tsx.
vi.mock('@/pages/public/kb/HelpBrandHead', () => ({ HelpBrandHead: () => null }));

import { __resetKbApiForTests } from '@/lib/kb-api';
import HelpIndexPage from '@/pages/public/kb/HelpIndexPage';
import HelpCategoryPage from '@/pages/public/kb/HelpCategoryPage';
import HelpArticlePage from '@/pages/public/kb/HelpArticlePage';
import HelpSearchPage from '@/pages/public/kb/HelpSearchPage';

const WS = '7b0e9d8c-1f2a-4b3c-9d4e-5f6a7b8c9d0e';
const ARTICLE = { id: 'a1', title: 'Returns', slug: 'returns', content: '<p>Seven days</p>', locale: 'en', updated_at: null };
const answers: Record<string, unknown> = {
  'help-host': { workspace_id: WS, platform: false },
  categories: { categories: [{ id: 'c1', name: 'Shop', slug: 'shop' }] },
  'category-articles': { articles: [{ title: 'Returns', slug: 'returns' }] },
  article: { article: ARTICLE },
  search: { results: [{ title: 'Returns', slug: 'returns' }] },
};
/** What each read answers with now: a status, or a request that never arrives. */
let down: Record<string, number | 'offline'> = {};
const asked: string[] = [];

function Where() { return <output data-testid="at">{useLocation().pathname}</output>; }

/** The pages over a fresh page load (kb-api keeps the host for the page's life). */
function visit(path: string) {
  __resetKbApiForTests();
  render(
    <MemoryRouter initialEntries={[path]}>
      <Where />
      <Routes>
        <Route path="/help/:locale" element={<HelpIndexPage />} />
        <Route path="/help/:locale/c/:slug" element={<HelpCategoryPage />} />
        <Route path="/help/:locale/a/:slug" element={<HelpArticlePage />} />
        <Route path="/help/:locale/search" element={<HelpSearchPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  down = {};
  asked.length = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const read = /\/api\/widget\/kb\/([a-z-]+)/.exec(url)![1];
    asked.push(read);
    const state = down[read];
    if (state === 'offline') throw new TypeError('Failed to fetch');
    return new Response(JSON.stringify(state ? { error: 'x' } : answers[read]), { status: state ?? 200 });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe.each([
  ['/help/en', 'Shop'],
  ['/help/en/a/returns', 'Returns'],
  ['/help/en/c/shop', 'Returns'],
  ['/help/en/search?q=returns', 'Returns'],
])('%s', (path, shown) => {
  const reads = { '/help/en': ['categories'], '/help/en/a/returns': ['article'], '/help/en/c/shop': ['categories', 'category-articles'], '/help/en/search?q=returns': ['search'] }[path]!;

  it.each([...reads.flatMap((r) => [[r, 503], [r, 429]] as const), ['help-host', 503], ['help-host', 'offline']] as const)('%s fails (%s): says so, keeps the address, and asks again on the button', async (read, state) => {
    down = { [read]: state };
    visit(path);
    const retry = await screen.findByRole('button', { name: 'Try again' });
    expect(screen.getByRole('alert').textContent).toContain('The help center is not available right now');
    expect(screen.queryByText(/No articles|No results/)).toBeNull();
    expect(screen.getByTestId('at').textContent).toBe(path.split('?')[0]);
    down = {};
    fireEvent.click(retry);
    expect((await screen.findAllByText(shown)).length).toBeGreaterThan(0);
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('a read that worked', () => {
  it.each([404, 400])('a missing article (%s) or category says so, under its address, with the way to the list', async (status) => {
    down = { article: status };
    visit('/help/en/a/gone');
    expect(await screen.findByRole('heading', { name: 'Article not found' })).toBeTruthy();
    expect(screen.getByTestId('at').textContent).toBe('/help/en/a/gone');
    expect(screen.getByRole('link', { name: 'All articles' }).getAttribute('href')).toBe('/help/en');
    cleanup();
    visit('/help/fa/c/gone');
    expect(await screen.findByRole('heading', { name: 'این دسته پیدا نشد' })).toBeTruthy();
    fireEvent.click(screen.getByRole('link', { name: 'همهٔ مقاله‌ها' }));
    expect(screen.getByTestId('at').textContent).toBe('/help/fa');
  });

  it('a host without a help center is an empty one, asked once', async () => {
    down = { 'help-host': 404 };
    visit('/help/en');
    expect(await screen.findByText('No articles published yet.')).toBeTruthy();
    expect(asked).toEqual(['help-host']);
  });

  it('is said in the page\'s language', async () => {
    down = { categories: 503 };
    visit('/help/fa');
    expect((await screen.findByRole('alert')).textContent).toContain('مرکز راهنما فعلاً در دسترس نیست');
    expect(screen.getByRole('button', { name: 'تلاش دوباره' })).toBeTruthy();
    cleanup();
    visit('/help/tr');
    expect((await screen.findByRole('alert')).textContent).toContain('Yardım merkezine şu anda ulaşılamıyor');
  });
});

describe('another category whose read fails', () => {
  it('shows nothing of the one before it', async () => {
    __resetKbApiForTests();
    let go!: ReturnType<typeof useNavigate>;
    function Go() { go = useNavigate(); return null; }
    render(
      <MemoryRouter initialEntries={['/help/en/c/shop']}>
        <Go />
        <Routes><Route path="/help/:locale/c/:slug" element={<HelpCategoryPage />} /></Routes>
      </MemoryRouter>,
    );
    expect(await screen.findByText('Returns')).toBeTruthy();
    down = { categories: 503 };
    act(() => go('/help/en/c/delivery'));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.queryByText('Shop')).toBeNull();
    expect(screen.queryByText('Returns')).toBeNull();
  });
});

describe('a search made before the last one answered', () => {
  it('waits for its own answer: the one given up says neither "no results" nor a failure', async () => {
    const answer: Record<string, (r: Response) => void> = {};
    vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => {
      if (!/\/search/.test(url)) return Promise.resolve(new Response(JSON.stringify(answers['help-host']), { status: 200 }));
      return new Promise<Response>((resolve, reject) => {
        answer[new URL(url, 'https://help.test').searchParams.get('q')!] = resolve;
        init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      });
    }));
    __resetKbApiForTests();
    let go!: ReturnType<typeof useNavigate>;
    function Go() { go = useNavigate(); return null; }
    render(
      <MemoryRouter initialEntries={['/help/en/search?q=first']}>
        <Go />
        <Routes><Route path="/help/:locale/search" element={<HelpSearchPage />} /></Routes>
      </MemoryRouter>,
    );
    await waitFor(() => expect(answer.first).toBeTruthy());
    act(() => go('/help/en/search?q=second'));
    await waitFor(() => expect(answer.second).toBeTruthy());
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(screen.getByText('Searching…')).toBeTruthy();
    expect(screen.queryByText('No results.')).toBeNull();
    act(() => answer.second(new Response(JSON.stringify(answers.search), { status: 200 })));
    expect(await screen.findByText('Returns')).toBeTruthy();
  });
});
