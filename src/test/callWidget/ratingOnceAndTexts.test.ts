/**
 * The call widget's engine (public/call-widget/runtime.js):
 *
 *  - a rating is sent once per call: a second tap while the first is on its
 *    way (or after it) sends nothing; the next call rates again, also when the
 *    answer about the last one comes after it;
 *  - one that could not be saved thanks the visitor all the same and goes
 *    once more on its own;
 *  - the comment box takes what the server takes (1,000 characters);
 *  - a `{name}` placeholder takes its value as it is: a `$&` or `$1` in an
 *    operator's name or a workspace's text is no replacement pattern.
 *
 * @vitest-environment node
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { closeCallWidgets, fakeApi, mountCallWidget, settle, type ApiAnswer, type Engine } from './mountCallWidget';

afterEach(() => { closeCallWidgets(); vi.useRealTimers(); });

type Rating = Engine & { ratingValue: number; ratingComment: string; submitRating(): void };

function engine(answer?: () => Promise<ApiAnswer>, bootstrap: Record<string, unknown> = {}) {
  const api = fakeApi((req) => (answer && /\/rate$/.test(req.path) ? answer() : undefined));
  const m = mountCallWidget({ locale: 'en', fetch: api.fetch, bootstrap });
  return { api, c: m.ctrl as unknown as Rating };
}
const rates = (api: ReturnType<typeof fakeApi>) => api.requests.filter((r) => r.method === 'POST' && /\/calls\/[^/]+\/rate$/.test(r.path));

describe('a call\'s rating', () => {
  it('two taps while it is on its way send one rating', async () => {
    let release!: () => void;
    const held = new Promise<ApiAnswer>((r) => { release = () => r({ status: 200, body: { ok: true } }); });
    const { api, c } = engine(() => held);
    c.endedCallId = 'c1';
    c.ratingValue = 5;
    c.submitRating();
    c.submitRating();
    release();
    await settle();
    expect(rates(api)).toHaveLength(1);
    expect(rates(api)[0].body).toMatchObject({ rating: 5 });
    expect(c.ratingSubmitted).toBe(true);
    c.submitRating();
    await settle();
    expect(rates(api)).toHaveLength(1);
  });

  it.each<[string, ApiAnswer]>([
    ['the network', 'network'],
    ['the server (it could not save it)', { status: 500, body: { error: 'rating_failed' } }],
  ])('failed by %s: the card ends, and it goes once more, no more', async (_by, answer) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const { api, c } = engine(() => Promise.resolve(answer));
    const session = c.session;
    c.endedCallId = 'c1';
    c.ratingValue = 3;
    c.submitRating();
    await settle();
    expect(c.ratingSubmitted).toBe(true);
    c.submitRating();
    await settle();
    expect(rates(api)).toHaveLength(1);
    // The visitor closed the card and is on another call by then.
    c.reset();
    c.session = 'another call';
    await vi.advanceTimersByTimeAsync(60_000);
    await settle();
    expect(rates(api)).toHaveLength(2);
    expect(rates(api)[1]).toMatchObject({ path: rates(api)[0].path, body: { rating: 3 } });
    expect(rates(api)[1].headers['x-cc-session']).toBe(session);
  });

  it('one the server refuses for good is not sent again', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const { api, c } = engine(() => Promise.resolve({ status: 403, body: { error: 'forbidden' } }));
    c.endedCallId = 'c1';
    c.ratingValue = 3;
    c.submitRating();
    await settle();
    expect(c.ratingSubmitted).toBe(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(rates(api)).toHaveLength(1);
  });
});

describe('the next call after a rating still on its way', () => {
  it('is rated on its own: the late answer is about the call before it', async () => {
    let release!: (a: ApiAnswer) => void;
    const answers: Array<Promise<ApiAnswer>> = [new Promise<ApiAnswer>((r) => { release = r; }), Promise.resolve({ body: { ok: true } })];
    const { api, c } = engine(() => answers.shift()!);
    c.endedCallId = 'c1';
    c.ratingValue = 5;
    c.submitRating();
    c.reset();
    Object.assign(c, { state: 'ended', endedCallId: 'c2', ratingValue: 2 });
    release({ body: { ok: true } });
    await settle();
    expect(c.ratingSubmitted).toBe(false);
    c.submitRating();
    await settle();
    expect(rates(api).map((r) => [r.path.split('/')[4], r.body?.rating])).toEqual([['c1', 5], ['c2', 2]]);
    expect(c.ratingSubmitted).toBe(true);
  });
});

describe('the rating\'s comment', () => {
  it('is no longer than the server takes', () => {
    const m = mountCallWidget({ locale: 'en' });
    m.open();
    m.set({ state: 'ended', endedCallId: 'c1' });
    expect(m.q<HTMLTextAreaElement>('[data-screen="rating"] textarea')!.maxLength).toBe(1000);
  });
});

describe('a placeholder takes its value as it is', () => {
  it.each(['A$&B', '$1', "$'", '$`', '$$'])('%j', (value) => {
    const { c } = engine();
    expect(c.t('err_wait_seconds', { n: value })).toBe(`Please wait ${value}s before sending another request.`);
  });

  it('a workspace\'s own text too', () => {
    const { c } = engine(undefined, { config: { custom_texts: { en: { err_wait_seconds: 'Back in {n}' } } } });
    expect(c.t('err_wait_seconds', { n: '$&' })).toBe('Back in $&');
  });
});
