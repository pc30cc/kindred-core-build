// @vitest-environment node
/**
 * What a visitor can do with their chat (docs/visitor-widget/P6.md §3): the
 * one rule of the plan, the workspace's switches and the platform's mail
 * switch, the look of a rating, and what the visitor's tabs may say to each
 * other.
 */
import { describe, expect, it } from 'vitest';
import {
  CONTROL_COLUMNS, CONTROL_LIMITS, CONTROL_MAIL_COLUMNS, CONTROL_MAIL_PARTS, CONTROL_PARTS_OFF, CONTROL_SWITCHES,
  END_CHAT_REFUSALS, EXPORT_REFUSALS, RATING_STYLES, RATING_STYLE_SWITCH, controlParts, controlsShown, isTabMessage,
  publicRatingStyle, templateRatingLook, type ControlPart,
} from '../../../shared/widgetControls';
import { VISITOR_WIDGET_PLAN_KEYS } from '../../../shared/visitorWidgetPlanKeys';
import { INACTIVITY_CLOSE_RACE_GRACE_SECONDS } from '../../../shared/inactivityClose';

const PARTS = Object.keys(CONTROL_SWITCHES) as ControlPart[];
const plan = (...parts: ControlPart[]) => Object.fromEntries(parts.map((part) => [CONTROL_SWITCHES[part].planKey, true]));
const row = (...parts: ControlPart[]) => Object.fromEntries(parts.map((part) => [CONTROL_SWITCHES[part].column, true]));
const ALL_KEYS = { ...plan(...PARTS), [RATING_STYLE_SWITCH.planKey]: true };
const ALL_ROW = { ...row(...PARTS), rating_style: 'numbers' };

describe('controlParts', () => {
  it('a part is on with its own key and its own switch, whatever the others are', () => {
    for (const part of PARTS) {
      const others = PARTS.filter((other) => other !== part);
      expect(controlParts(plan(part), row(part), true), part).toEqual({ ...CONTROL_PARTS_OFF, [part]: true });
      expect(controlParts(plan(...others), ALL_ROW, true)[part], `${part} without its key`).toBe(false);
      expect(controlParts(ALL_KEYS, row(...others), true)[part], `${part} not turned on`).toBe(false);
    }
  });

  it('a mail needs the platform\'s switch as well; nothing else does', () => {
    const on = controlParts(ALL_KEYS, ALL_ROW, true);
    const off = controlParts(ALL_KEYS, ALL_ROW, false);
    for (const part of PARTS) expect([on[part], off[part]], part).toEqual([true, !CONTROL_MAIL_PARTS.includes(part)]);
    expect(CONTROL_MAIL_COLUMNS).toEqual(['transcript_email_enabled', 'rating_reminder_enabled']);
  });

  it('only a real `true` counts, a plan that was not read gives nothing', () => {
    for (const given of ['true', 1, null, undefined]) expect(controlParts(ALL_KEYS, { end_chat_enabled: given } as never, true).end).toBe(false);
    for (const features of [null, undefined, {}]) expect(controlParts(features, ALL_ROW, true)).toEqual(CONTROL_PARTS_OFF);
    expect(controlParts(ALL_KEYS, null, true)).toEqual(CONTROL_PARTS_OFF);
  });

  it('a look nobody could have saved, or the plan does not give, is the template\'s own', () => {
    for (const style of RATING_STYLES) expect(controlParts(ALL_KEYS, { rating_style: style }, false).rating).toBe(style);
    for (const style of ['hearts', '', null, 5]) expect(controlParts(ALL_KEYS, { rating_style: style } as never, false).rating).toBe('auto');
    expect(controlParts({}, { rating_style: 'numbers' }, false).rating).toBe('auto');
  });
});

describe('what a widget is told', () => {
  const only = (over: object) => ({ ...CONTROL_PARTS_OFF, ...over });

  it('the look equal to the template\'s own is no choice', () => {
    for (const id of ['default', 'intl', 't1', 't1-intl']) expect([templateRatingLook(id), publicRatingStyle(only({ rating: 'stars' }), id), publicRatingStyle(only({ rating: 'faces' }), id)]).toEqual(['stars', null, 'faces']);
    for (const id of ['t2', 't2-intl']) expect([templateRatingLook(id), publicRatingStyle(only({ rating: 'stars' }), id), publicRatingStyle(only({ rating: 'faces' }), id)]).toEqual(['faces', 'stars', null]);
    for (const id of ['default', 't2']) expect([publicRatingStyle(only({ rating: 'numbers' }), id), publicRatingStyle(only({}), id)]).toEqual(['numbers', null]);
  });

  it('nothing at all while every part is off, and for the reminder alone, which is the server\'s', () => {
    for (const parts of [CONTROL_PARTS_OFF, only({ reminder: true }), only({ rating: 'stars' })]) expect(controlsShown(parts, 'default')).toBe(false);
    for (const parts of [only({ menu: true }), only({ window: true }), only({ end: true }), only({ export: true }), only({ transcript: true }), only({ rating: 'faces' })]) {
      expect(controlsShown(parts, 'default')).toBe(true);
    }
    expect(controlsShown(only({ rating: 'stars' }), 't2')).toBe(true);
  });

  it('every key is on sale in the plan editor\'s list, every column is known to a save', () => {
    const keys = [...Object.values(CONTROL_SWITCHES).map((s) => s.planKey), RATING_STYLE_SWITCH.planKey];
    expect(new Set(keys).size).toBe(7);
    for (const key of keys) expect(VISITOR_WIDGET_PLAN_KEYS).toContain(key);
    expect([...CONTROL_COLUMNS].sort()).toEqual([
      'chat_export_enabled', 'chat_menu_enabled', 'chat_window_enabled', 'end_chat_enabled', 'rating_reminder_enabled', 'rating_style', 'transcript_email_enabled',
    ]);
  });

  it('a refusal has a code: a bare 403 reads as an expired session', () => {
    for (const { status, body } of [...Object.values(END_CHAT_REFUSALS), ...Object.values(EXPORT_REFUSALS)]) {
      expect(body.code).toBe(body.error.toUpperCase());
      expect([403, 409, 503]).toContain(status);
    }
  });
});

describe('what one tab says to the others', () => {
  const CID = '33333333-3333-4333-8333-333333333333';
  const GOOD = [
    { v: 1, t: 'hello' }, { v: 1, t: 'read', cid: CID, at: 5 }, { v: 1, t: 'changed', cid: CID.toUpperCase() }, { v: 1, t: 'quiet', id: CID },
    { v: 1, t: 'sound', on: false }, { v: 1, t: 'call', on: true }, { v: 1, t: 'win', s: 'open' }, { v: 1, t: 'win', s: 'here' }, { v: 1, t: 'win', s: 'closed' },
  ];
  it('is one of nine messages', () => { for (const m of GOOD) expect(isTabMessage(m), JSON.stringify(m)).toBe(true); });
  it('is never a text, a name, a token or anything besides', () => {
    const bad: unknown[] = [
      null, undefined, 'hello', 1, [], [GOOD[0]], {}, { t: 'hello' }, { v: 2, t: 'hello' }, { v: '1', t: 'hello' }, { v: 1, t: 'other' },
      { v: 1, t: 'hello', text: 'x' }, { v: 1, t: 'read' }, { v: 1, t: 'read', cid: CID }, { v: 1, t: 'read', cid: 'c1', at: 5 }, { v: 1, t: 'read', cid: `${CID} `, at: 5 }, { v: 1, t: 'read', cid: CID, at: 5, body: 'x' }, { v: 1, t: 'quiet', id: 'i1' },
      { v: 1, t: 'sound', on: 'true' }, { v: 1, t: 'sound' }, { v: 1, t: 'win', s: 'maximised' }, { v: 1, t: 'win' }, { v: 1, t: 'call', on: true, cid: CID },
    ];
    for (const m of bad) expect(isTabMessage(m), JSON.stringify(m)).toBe(false);
  });
});

it('the limits stand in a sensible order, and the inactivity close keeps its own grace', () => {
  expect(CONTROL_LIMITS.reminderUntilHours).toBeGreaterThan(CONTROL_LIMITS.reminderAfterHours);
  expect(CONTROL_LIMITS.callStaleSeconds).toBeGreaterThan(2 * CONTROL_LIMITS.callBeatSeconds);
  expect(INACTIVITY_CLOSE_RACE_GRACE_SECONDS).toBe(60);
});
