/**
 * The help center's front page in the app: the categories that hold an
 * article, then the published articles without a category, and the way to
 * more when the server has more than its first page.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

vi.mock('@/lib/seoHead', () => ({ applySeoHead: () => {}, clearSeoHead: () => {} }));
vi.mock('@/pages/public/kb/HelpBrandHead', () => ({ HelpBrandHead: () => null }));

import { __resetKbApiForTests } from '@/lib/kb-api';
import HelpIndexPage from '@/pages/public/kb/HelpIndexPage';

const article = (n: number, category_id: string | null = null) => ({ id: `a${n}`, title: `Article ${n}`, slug: `article-${n}`, category_id });
let categories: unknown;
let pages: Record<string, { articles: unknown[]; next_offset: number | null } | number>;
const offsets: string[] = [];

beforeEach(() => {
  __resetKbApiForTests();
  offsets.length = 0;
  pages = {};
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const at = new URL(url, 'https://help.test');
    if (at.pathname.endsWith('/help-host')) return new Response(JSON.stringify({ workspace_id: '7b0e9d8c-1f2a-4b3c-9d4e-5f6a7b8c9d0e' }));
    if (at.pathname.endsWith('/categories')) return new Response(JSON.stringify(categories));
    const offset = at.searchParams.get('offset')!;
    offsets.push(offset);
    const page = pages[offset];
    return typeof page === 'number' ? new Response('{}', { status: page }) : new Response(JSON.stringify(page));
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const show = () => render(
  <MemoryRouter initialEntries={['/help/en']}>
    <Routes><Route path="/help/:locale" element={<HelpIndexPage />} /></Routes>
  </MemoryRouter>,
);
const links = () => screen.getAllByRole('link').map((a) => a.getAttribute('href'));

describe('the help center\'s front page', () => {
  it('lists the articles without a category when there is no category', async () => {
    categories = { categories: [], articles: [article(1), article(2)], article_total: 2 };
    show();
    expect(await screen.findByText('Article 1')).toBeTruthy();
    expect(links()).toEqual(['/help/en/a/article-1', '/help/en/a/article-2']);
    expect(screen.queryByText('No articles published yet.')).toBeNull();
    expect(screen.queryByRole('button', { name: 'More articles' })).toBeNull();
  });

  it('beside them, only the categories that hold an article, whose articles stay there', async () => {
    categories = {
      categories: [{ id: 'c1', name: 'Shop', slug: 'shop', article_count: 1 }, { id: 'c2', name: 'Empty', slug: 'empty', article_count: 0 }],
      articles: [article(1, 'c1'), article(2)], article_total: 2,
    };
    show();
    expect(await screen.findByText('Shop')).toBeTruthy();
    expect(links()).toEqual(['/help/en/c/shop', '/help/en/a/article-2']);
  });

  it('nothing published: said', async () => {
    categories = { categories: [{ id: 'c2', name: 'Empty', slug: 'empty', article_count: 0 }], articles: [], article_total: 0 };
    show();
    expect(await screen.findByText('No articles published yet.')).toBeTruthy();
  });

  it('more reads on past pages that hold only articles of a category, and a failed one is asked again', async () => {
    categories = { categories: [{ id: 'c1', name: 'Shop', slug: 'shop', article_count: 2 }], articles: [article(1)], article_total: 4 };
    pages = { 1: { articles: [article(2, 'c1'), article(3, 'c1')], next_offset: 3 }, 3: 503 };
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'More articles' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByText('Article 1')).toBeTruthy();
    pages[3] = { articles: [article(4)], next_offset: null };
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Article 4')).toBeTruthy();
    expect(offsets).toEqual(['1', '3', '1', '3']);
    expect(links()).toEqual(['/help/en/c/shop', '/help/en/a/article-1', '/help/en/a/article-4']);
    await waitFor(() => expect(screen.queryByRole('button')).toBeNull());
  });

  it('no button when every article left is in a category', async () => {
    categories = { categories: [{ id: 'c1', name: 'Shop', slug: 'shop', article_count: 60 }], articles: [article(1)], article_total: 61 };
    show();
    expect(await screen.findByText('Article 1')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'More articles' })).toBeNull();
  });
});
