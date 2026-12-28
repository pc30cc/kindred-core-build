// @vitest-environment node
/** Where "book a time" goes (shared/widgetBooking.ts) and the topic that asks for it (docs/visitor-widget/P2C.md §4). */
import { describe, expect, it } from 'vitest';
import {
  CHAT_TEMPLATE_TOPIC_KINDS, cleanTemplateOptionsInput, readTemplateOptions, topicAction, visitorTopics, withTopicAction, type ChatTemplateTopic,
} from '../../../shared/chatTemplateCatalog';
import { bookingDestination, parseBookingUrl } from '../../../shared/widgetBooking';

const OWN = 'https://shop.example/book';
const BRAND = 'https://brand.example/demo';
const DEPARTMENT = '0b7f6c1e-2f7a-4f0e-9a6b-1c2d3e4f5a6b';

describe('bookingDestination', () => {
  it('the workspace\'s own link, then the brand\'s in the platform\'s own workspace only', () => {
    expect(bookingDestination({ workspaceUrl: OWN, brandUrl: BRAND, platformWorkspace: true })).toBe(OWN);
    expect(bookingDestination({ workspaceUrl: null, brandUrl: BRAND, platformWorkspace: true })).toBe(BRAND);
    for (const platformWorkspace of [false, undefined]) {
      expect(bookingDestination({ workspaceUrl: null, brandUrl: BRAND, platformWorkspace })).toBeNull();
    }
    expect(bookingDestination({})).toBeNull();
  });
  it('a stored link that is not an https page is no link', () => {
    for (const bad of ['http://shop.example', 'javascript:alert(1)', 'https://a:b@shop.example', 'shop.example', 5, '']) {
      expect(bookingDestination({ workspaceUrl: bad }), String(bad)).toBeNull();
      expect(bookingDestination({ workspaceUrl: bad, brandUrl: BRAND, platformWorkspace: true })).toBe(BRAND);
    }
  });
});

describe('parseBookingUrl', () => {
  it('cleans, clears and refuses', () => {
    expect(parseBookingUrl(` ${OWN} `)).toEqual({ ok: true, url: OWN });
    for (const none of [null, undefined, '', '  ']) expect(parseBookingUrl(none)).toEqual({ ok: true, url: null });
    for (const bad of ['http://shop.example', 'data:text/html,x', `https://shop.example/${'x'.repeat(300)}`, 7, {}, ' '.repeat(5000)]) {
      expect(parseBookingUrl(bad)).toEqual({ ok: false, code: 'invalid_booking_url' });
    }
  });
});

describe('a booking topic', () => {
  const clean = (over: Record<string, unknown>) => cleanTemplateOptionsInput({ topics: [{ label: 'Book a demo', icon: 'clock', kind: 'link', ...over }] });
  const topics = (over: Record<string, unknown> = {}): ChatTemplateTopic[] =>
    [{ label: 'Book a demo', icon: 'clock', kind: 'link', booking: true, fallback: 'Ask about a demo', ...over }];

  it('keeps its department and never an address of its own', () => {
    expect(clean({ booking: true, url: OWN, departmentId: DEPARTMENT.toUpperCase(), fallback: ' Ask ' })).toEqual({
      ok: true, value: { topics: [{ label: 'Book a demo', icon: 'clock', kind: 'link', booking: true, departmentId: DEPARTMENT, fallback: 'Ask' }] },
    });
    for (const none of ['', null, undefined]) {
      expect(clean({ booking: true, departmentId: none })).toEqual({ ok: true, value: { topics: [{ label: 'Book a demo', icon: 'clock', kind: 'link', booking: true }] } });
    }
    for (const bad of [{ booking: true, departmentId: 'sales' }, { booking: true, departmentId: 5 }, { booking: 'yes' }]) {
      expect(clean(bad), JSON.stringify(bad)).toMatchObject({ ok: false, key: 'topics' });
    }
    // A department only with a booking: a page, or a plain topic, has none.
    expect(clean({ url: OWN, departmentId: DEPARTMENT })).toEqual({ ok: true, value: { topics: [{ label: 'Book a demo', icon: 'clock', kind: 'link', url: OWN }] } });
  });

  it('opens the link, else starts the conversation under its own words, with its department', () => {
    const now = { aiAnswers: false, locale: 'en' };
    expect(visitorTopics(topics({ departmentId: DEPARTMENT }), { ...now, booking: OWN })).toEqual([{ label: 'Book a demo', icon: 'clock', url: OWN }]);
    expect(visitorTopics(topics({ departmentId: DEPARTMENT }), { ...now, booking: null })).toEqual([{ label: 'Ask about a demo', icon: 'clock', departmentId: DEPARTMENT }]);
    expect(visitorTopics(topics(), now)).toEqual([{ label: 'Ask about a demo', icon: 'clock' }]);
    // A page of its own is not touched by the booking link.
    expect(visitorTopics([{ label: 'Docs', icon: 'help', kind: 'link', url: BRAND }], { ...now, booking: OWN })).toEqual([{ label: 'Docs', icon: 'help', url: BRAND }]);
  });

  it('without a page names the callback it may ask for, beside the words of the conversation it else starts', () => {
    const now = { aiAnswers: false, locale: 'en', callback: true };
    expect(visitorTopics(topics({ departmentId: DEPARTMENT }), now)).toEqual([{ label: 'Ask about a demo', icon: 'clock', departmentId: DEPARTMENT, callback: 'Book a demo' }]);
    expect(visitorTopics(topics(), { ...now, booking: OWN })).toEqual([{ label: 'Book a demo', icon: 'clock', url: OWN }]);
    // Only a booking asks for one: not a page without an address, an AI that does not answer, or a plain topic.
    const others: ChatTemplateTopic[] = [{ label: 'Docs', icon: 'help', kind: 'link' }, { label: 'Ask the AI', icon: 'help', kind: 'ai', fallback: 'Ask us' }, { label: 'Prices', icon: 'card' }];
    expect(visitorTopics(others, now).some((t) => 'callback' in t)).toBe(false);
  });

  it('is read by a build from before it as a page without an address: no topic of the workspace is lost', () => {
    // What that build checked: a known kind, else the whole list was refused.
    expect(CHAT_TEMPLATE_TOPIC_KINDS).toEqual(['ai', 'link']);
    const stored = { topics: [{ label: 'Prices', icon: 'card' }, ...topics({ departmentId: DEPARTMENT })] };
    expect(readTemplateOptions(stored).topics).toHaveLength(2);
    expect(stored.topics.every((t) => !('kind' in t) || (CHAT_TEMPLATE_TOPIC_KINDS as readonly unknown[]).includes(t.kind))).toBe(true);
  });

  it('the panel\'s action, and a change of it, keeps the words and drops what only the old one used', () => {
    const page: ChatTemplateTopic = { label: 'A', icon: 'tag', kind: 'link', url: OWN, fallback: 'B' };
    expect([{}, { kind: 'ai' as const }, page, topics()[0]].map((t) => topicAction(t))).toEqual(['message', 'ai', 'link', 'booking']);
    expect(withTopicAction(page, 'booking')).toEqual({ label: 'A', icon: 'tag', kind: 'link', booking: true, fallback: 'B' });
    expect(withTopicAction(topics({ departmentId: DEPARTMENT })[0], 'ai')).toEqual({ label: 'Book a demo', icon: 'clock', kind: 'ai', fallback: 'Ask about a demo' });
    expect(withTopicAction(page, 'link')).toEqual(page);
    expect(withTopicAction(page, 'message')).toEqual({ label: 'A', icon: 'tag' });
  });
});
