/**
 * shared/callScreenShare.ts and shared/widgetCallWords.ts: which part is on,
 * what a call's row may say about a shown screen, who may start and why not,
 * and that every reason has words.
 */
import { describe, expect, it } from 'vitest';
import {
  callParts, canStartShare, canViewShare, hasScreenShare, isShareStale, readScreenShare, readShareAbility, readShareMessage, recordingBlocksShare,
  RECORDING_ALLOWS_SHARE, SCREEN_SHARE_BLOCKS, SCREEN_SHARE_LIMITS, SCREEN_SHARE_REFUSALS, screenShareRefusal, screenShareView, shareAttributes, shareMessage,
  type RoomMember, type ScreenShareRefusal, type StoredScreenShare,
} from '../../../shared/callScreenShare';
import { CALL_WORDS, SHARE_WORD_KEYS } from '../../../shared/widgetCallWords';
import { RECORDING_STARTS_FROM } from '../../../server/services/calls/recordingStart';
import { visitorCallWords, visitorShareWords } from '../../../server/services/widget/visitorWords';

const AT = '2026-12-27T10:00:00.000Z';
const SHARE: StoredScreenShare = { v: 1, id: '11111111-1111-4111-8111-111111111111', side: 'visitor', identity: 'visitor:visitor:abc', sid: 'PA_1', state: 'granted', at: AT };
const member = (over: Partial<RoomMember> = {}): RoomMember => ({ identity: 'operator:0011223344556677', sid: 'PA_9', attributes: { share_view: '1' }, showsScreen: false, ...over });

describe('what is on', () => {
  const plan = { widget_call_actions: true, call_screen_share: true };
  const row = { call_actions_enabled: true, call_screen_share_enabled: true };
  it('needs the plan and the workspace, and sharing the platform\'s switch too', () => {
    expect(callParts(plan, row, true)).toEqual({ actions: true, share: true });
    expect(callParts(plan, row, false)).toEqual({ actions: true, share: false });
    expect(callParts(plan, {}, true)).toEqual({ actions: false, share: false });
    expect(callParts(null, row, true)).toEqual({ actions: false, share: false });
    expect(callParts({ ...plan, widget_call_actions: false }, row, true)).toEqual({ actions: false, share: true });
    expect(callParts(plan, { ...row, call_screen_share_enabled: 'true' }, true)).toEqual({ actions: true, share: false });
  });
});

describe('the call\'s row', () => {
  it('reads back what was stored, and nothing more', () => {
    expect(readScreenShare({ ...SHARE, user_id: 'x', name: 'y' })).toEqual(SHARE);
    expect(readScreenShare(JSON.parse(JSON.stringify({ ...SHARE, state: 'live' })))).toEqual({ ...SHARE, state: 'live' });
  });
  it('one it cannot read is none to show, and still one to a recording', () => {
    const bad = [{}, [], 'x', 1, { ...SHARE, v: 2 }, { ...SHARE, id: 'x' }, { ...SHARE, side: 'internal' }, { ...SHARE, state: 'on' }, { ...SHARE, identity: '' }, { ...SHARE, sid: 'x'.repeat(101) }, { ...SHARE, at: 'soon' }];
    for (const value of bad) expect([readScreenShare(value), hasScreenShare(value)], JSON.stringify(value)).toEqual([null, true]);
    expect([hasScreenShare(null), hasScreenShare(undefined)]).toEqual([false, false]);
  });
  it('is over when its connection is gone, or no picture came in time', () => {
    const at = Date.parse(AT);
    const holder = member({ identity: SHARE.identity, sid: SHARE.sid });
    const late = at + SCREEN_SHARE_LIMITS.publishWithinMs + 1;
    expect(isShareStale(SHARE, [holder], at + 1000)).toBe(false);
    expect(isShareStale(SHARE, [holder], late)).toBe(true);
    expect(isShareStale(SHARE, [{ ...holder, showsScreen: true }], late)).toBe(false);
    // The same person in another tab: another connection, which never shared.
    expect(isShareStale(SHARE, [{ ...holder, sid: 'PA_2', showsScreen: true }], at + 1000)).toBe(true);
    expect(isShareStale(SHARE, [], at)).toBe(true);
  });
  it('a recording that runs, starts or is being saved blocks it, by the very list a recording starts from', () => {
    expect([...RECORDING_ALLOWS_SHARE].sort()).toEqual([...RECORDING_STARTS_FROM].sort());
    expect(['pending', 'recording', 'finalizing', undefined, null].map(recordingBlocksShare)).toEqual([true, true, true, true, true]);
    expect(RECORDING_ALLOWS_SHARE.map(recordingBlocksShare)).toEqual([false, false, false]);
  });
});

describe('what a participant is told', () => {
  const ask = { live: true, recording: false, share: null, me: 'operator:0011223344556677' };
  it('nobody shows, and nothing is in the way', () => {
    expect(screenShareView(ask)).toEqual({ holder: null, mine: false, blocked: null });
    expect(screenShareView({ ...ask, others: [member()] }).blocked).toBeNull();
  });
  it('each reason in its order: the first one that holds is told', () => {
    const plain = [member({ attributes: {} })];
    expect(screenShareView({ ...ask, live: false, recording: true, share: SHARE, others: [] })).toEqual({ holder: null, mine: false, blocked: 'call_not_active' });
    expect(screenShareView({ ...ask, recording: true, share: SHARE, others: [] }).blocked).toBe('call_recording');
    expect(screenShareView({ ...ask, share: SHARE, others: [] })).toEqual({ holder: 'visitor', mine: false, blocked: 'screen_share_busy' });
    expect(screenShareView({ ...ask, others: [] }).blocked).toBe('nobody_there');
    expect(screenShareView({ ...ask, others: [member(), ...plain] }).blocked).toBe('viewer_cannot_show');
  });
  it('the holder is told it is theirs, by their identity in the room alone', () => {
    expect(screenShareView({ ...ask, me: SHARE.identity, share: SHARE })).toEqual({ holder: 'visitor', mine: true, blocked: null });
    expect(screenShareView({ ...ask, me: null, share: SHARE })).toMatchObject({ mine: false, blocked: 'screen_share_busy' });
  });
  it('says nothing about who that is', () => {
    expect(JSON.stringify(screenShareView({ ...ask, share: SHARE }))).not.toMatch(/PA_1|visitor:|1111/);
  });
});

describe('what a client can do', () => {
  it('only a client that says so, and the room reads the same', () => {
    expect(readShareAbility({ view: true, start: true })).toEqual({ view: true, start: true });
    expect(readShareAbility({ view: true, start: 'yes' })).toEqual({ view: true, start: false });
    for (const none of [undefined, null, true, [], {}, { view: 'true' }, { start: true }]) expect(readShareAbility(none), JSON.stringify(none)).toBeNull();
    const both = shareAttributes({ view: true, start: true });
    const phone = shareAttributes({ view: true, start: false });
    expect([canViewShare(both), canStartShare(both), canViewShare(phone), canStartShare(phone)]).toEqual([true, true, true, false]);
    expect([canViewShare(undefined), canStartShare({}), canViewShare({ share_view: 'true' })]).toEqual([false, false, false]);
  });
  it('a message of the room asks or declines; anything else is nothing', () => {
    expect([readShareMessage(shareMessage('ask')), readShareMessage(shareMessage('no'))]).toEqual(['ask', 'no']);
    for (const none of ['', '{', 'null', '[]', '{"v":2,"t":"ask"}', '{"v":1,"t":"start"}', `{"v":1,"t":"ask","x":"${'a'.repeat(300)}"}`, 7, null]) expect(readShareMessage(none), String(none)).toBeNull();
  });
});

describe('refusals and words', () => {
  it('every refusal carries its code twice: a 403 without `code` makes the chat renew its session', () => {
    for (const error of Object.keys(SCREEN_SHARE_REFUSALS) as ScreenShareRefusal[]) {
      const { status, body } = screenShareRefusal(error);
      expect(status).toBe(SCREEN_SHARE_REFUSALS[error]);
      expect(body).toMatchObject({ error, code: error });
    }
    expect(screenShareRefusal('plan_forbidden').body).toMatchObject({ capability: 'call_screen_share', upgrade_required: true });
    expect(screenShareRefusal('entitlements_unavailable').body).toMatchObject({ retryable: true });
  });
  it('a reason a visitor can meet while a call runs has words of its own', () => {
    for (const block of SCREEN_SHARE_BLOCKS.filter((b) => b !== 'call_not_active')) expect(SHARE_WORD_KEYS, block).toContain(block);
  });
  it('the words have the same keys and no placeholders in the three languages', () => {
    const keys = Object.keys(CALL_WORDS.en);
    for (const locale of ['en', 'fa', 'tr'] as const) {
      expect(Object.keys(CALL_WORDS[locale]), locale).toEqual(keys);
      for (const [key, text] of Object.entries(CALL_WORDS[locale])) expect(text, `${locale}.${key}`).toMatch(/^[^{}<>]+$/);
    }
    expect(CALL_WORDS.fa.warn).toMatch(/[\u0600-\u06ff]/);
  });
  it('a pack language is sent whole in its own words, and the call widget only the sharing', () => {
    expect(visitorCallWords('de')).toMatchObject({ language: 'de', words: { voice: 'Sprachanruf' } });
    expect(visitorCallWords('fa-IR')).toMatchObject({ language: 'fa', words: { callback: CALL_WORDS.fa.callback } });
    expect(visitorCallWords('xx')).toMatchObject({ language: 'en' });
    const share = visitorShareWords('ja');
    expect(share.language).toBe('ja');
    expect(Object.keys(share.words)).toEqual([...SHARE_WORD_KEYS]);
    expect(share.words).not.toHaveProperty('voice');
  });
});
