// @vitest-environment node
/**
 * The language a conversation's widget shows, for a run without the visitor's
 * own request ("Reply now", a draft): the same reading as the visitor's own
 * message has (configSnapshot.ts visitorTextLocale), so both answer "ok" in
 * one language. replyLanguage.ts over fakeServiceDb.ts.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeServiceDb, fakeServiceClient, type FakeServiceDb } from '../conversations/fakeServiceDb';

const state = vi.hoisted(() => ({ db: null as unknown as FakeServiceDb }));
vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeServiceClient(state.db) }));
const { conversationShownLocale, visitorReplyLocale } = await import('../../../server/services/ai-agent/replyLanguage.js');

const CONFIG = {} as never;
const REGION = ['en', 'fa', 'tr'];
const shown = (allow = REGION) => conversationShownLocale(CONFIG, 'ws', 'c', allow);
const answered = async () => (await visitorReplyLocale(CONFIG, 'ws', ['12345'], REGION, 'c')).locale;
const widget = (widget_language: string) => { state.db.tables.widget_settings = [{ workspace_id: 'ws', widget_language }]; };
const wrote = (created_at: string, ui_language?: string, sender_type = 'contact') => state.db.tables.conversation_messages
  .push({ id: created_at, conversation_id: 'c', sender_type, body: '12345', created_at, metadata: ui_language ? { ui_language } : {} });

beforeEach(() => {
  state.db = createFakeServiceDb();
  state.db.tables.workspaces = [{ id: 'ws', default_locale: 'en', widget_locale: null }];
  state.db.tables.conversations = [{ id: 'c', workspace_id: 'ws', visitor_session_id: 's' }];
  state.db.tables.visitor_sessions = [{ id: 's', workspace_id: 'ws', language: 'tr-TR' }];
  state.db.tables.conversation_messages = [];
  widget('auto');
});

describe('the language a conversation\'s widget shows', () => {
  it('fixed to a visitor language pack: the browser\'s, as on automatic', async () => {
    const auto = [await shown(), await answered()];
    expect(auto).toEqual(['tr', 'tr']);
    widget('de');
    expect([await shown(), await answered()]).toEqual(auto);
    widget('pt-BR');
    expect(await shown()).toBe('tr');
  });

  it('fixed to one of the region\'s: that one; to one the workspace\'s AI may not write: none', async () => {
    widget('fa');
    expect(await shown()).toBe('fa');
    expect(await shown(['en', 'tr'])).toBeNull();
  });

  it('what the widget spoke when they last wrote comes before the browser\'s', async () => {
    wrote('2026-12-25T08:00:00Z', 'en');
    wrote('2026-12-25T08:05:00Z', 'fa');
    wrote('2026-12-25T08:06:00Z', 'en', 'agent');
    expect([await shown(), await answered()]).toEqual(['fa', 'fa']);
    // Not one the AI writes in: the browser's.
    wrote('2026-12-25T08:10:00Z', 'de');
    expect(await shown()).toBe('tr');
  });
});
