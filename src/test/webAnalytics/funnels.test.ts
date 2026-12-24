/**
 * Funnels (server/services/webAnalytics/eventsService.ts): a page step is
 * what the person reads and types, while the tracked page is what the browser
 * reports, percent-encoded. The database is the shared in-memory fake.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeServiceDb, fakeServiceClient, type FakeServiceDb } from '../conversations/fakeServiceDb';

const state = vi.hoisted(() => ({ db: null as unknown as FakeServiceDb }));
vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeServiceClient(state.db) }));
vi.mock('../../../server/services/platformRegion.js', () => ({ getPlatformEditionOrNull: async () => 'international' }));

const { computeFunnel, createFunnel } = await import('../../../server/services/webAnalytics/eventsService.js');

const config = {} as never;
const WS = 'ws-1';
const DAY = { startDate: '2026-12-10', endDate: '2026-12-10' };

beforeEach(() => {
  state.db = createFakeServiceDb();
  state.db.tables.visitor_page_views = [];
  state.db.tables.web_analytics_events = [];
  state.db.tables.workspace_domains = [];
});

/** One visit of these pages, in this order. */
function visit(session: string, pages: string[]) {
  pages.forEach((page, i) => state.db.tables.visitor_page_views.push({
    id: `${session}-${i}`, workspace_id: WS, visitor_session_id: session, url: page, viewed_at: `2026-12-10T12:0${i}:00.000Z`,
  }));
}

async function reached(steps: Array<Record<string, unknown>>): Promise<number[]> {
  state.db.tables.web_analytics_funnels = [{ id: 'f1', workspace_id: WS, name: 'f', steps }];
  const out = await computeFunnel(config, WS, 'f1', DAY);
  return out!.results.map((r) => r.sessions);
}
const contains = (value: string) => ({ type: 'pageview', matcher: 'contains', value });
const exact = (value: string) => ({ type: 'pageview', matcher: 'exact', value });

describe('a page step', () => {
  it('in Persian finds the page the browser reports percent-encoded', async () => {
    visit('s1', [new URL('https://shop.test/محصولات/').pathname, '/checkout/']);
    expect(await reached([contains('/محصولات'), contains('/checkout')])).toEqual([1, 1]);
    expect(await reached([exact('/محصولات'), exact('/checkout')])).toEqual([1, 1]);
  });

  it('typed in the encoded form finds it too, whatever the case of the hex digits', async () => {
    visit('s1', ['/%d9%85/a', '/b']);
    expect(await reached([contains('/%D9%85'), contains('/b')])).toEqual([1, 1]);
  });

  it('with a last slash is that page and what is under it', async () => {
    visit('s1', ['/blog', '/checkout/']);
    visit('s2', ['/blog/post-1', '/checkout']);
    visit('s3', ['/blogger', '/checkout']);
    expect(await reached([contains('/blog/'), contains(' /checkout/ ')])).toEqual([2, 2]);
    expect(await reached([exact('/blog/'), exact('/checkout/')])).toEqual([1, 1]);
  });

  it('is compared without the query string, as the tracked page is', async () => {
    visit('s1', ['/cart?coupon=1', '/done']);
    expect(await reached([contains('/cart?coupon=2'), contains('/done')])).toEqual([1, 1]);
    expect(await reached([contains('?coupon=1'), contains('/done')])).toEqual([0, 0]);
  });

  it('with a broken escape is compared as it is', async () => {
    visit('s1', ['/100%/a', '/b']);
    expect(await reached([contains('/100%'), contains('/b')])).toEqual([1, 1]);
  });
});

it('an event step is the event of that name, spaces around it aside', async () => {
  visit('s1', ['/a']);
  state.db.tables.web_analytics_events = [{ id: 'e1', workspace_id: WS, visitor_session_id: 's1', event_name: 'signup', created_at: '2026-12-10T13:00:00.000Z' }];
  expect(await reached([contains('/a'), { type: 'event', eventName: ' signup ' }])).toEqual([1, 1]);
});

describe('a page step with a full address', () => {
  /** The steps written for the workspace, whose website is shop.test. */
  const saved = async (...values: string[]) => {
    state.db.rpc = (_fn, args) => ({ data: { verdict: 'created', funnel: { steps: args.p_steps } }, error: null });
    const funnel = await createFunnel(config, { workspaceId: WS, name: 'f', steps: values.map((v) => contains(v)) as never, userId: 'u', maxFunnels: 5 });
    return funnel.steps.map((s) => [(s as { matcher: string }).matcher, (s as { value: string }).value]);
  };
  beforeEach(() => {
    state.db.tables.workspace_domains = [{ workspace_id: WS, domain: 'shop.test' }, { workspace_id: 'ws-2', domain: 'other.test' }];
  });

  it('of the own site is saved as its path', async () => {
    expect(await saved('https://www.shop.test/cart?x=1#top', 'shop.test/blog/', 'http://fa.shop.test/%D9%85', 'https://shop.test'))
      .toEqual([['contains', '/cart'], ['contains', '/blog/'], ['contains', '/م'], ['exact', '/']]);
    expect(await saved('/cart', 'thanks.html')).toEqual([['contains', '/cart'], ['contains', 'thanks.html']]);
  });

  it('of another site is refused, and nothing is written', async () => {
    for (const foreign of ['https://other.test/cart', '//other.test/cart', 'https://notshop.test/cart']) {
      await expect(saved('/cart', foreign)).rejects.toMatchObject({ reason: 'foreign_address' });
    }
    expect(state.db.rpcs).toEqual([]);
  });

  it('is taken for the own site while the workspace lists none', async () => {
    state.db.tables.workspace_domains = [];
    expect(await saved('https://shop.test/cart', '/done')).toEqual([['contains', '/cart'], ['contains', '/done']]);
  });

  it('counts its page in a funnel saved before too', async () => {
    visit('s1', ['/cart', '/done']);
    expect(await reached([contains('https://shop.test/cart'), contains('/done')])).toEqual([1, 1]);
  });
});
