/**
 * WebYar's AI answers in the workspace's own language: Persian, unless the
 * workspace is set to another (server/services/ai-agent/workspaceLanguage.ts).
 * RESPOK's rule is untouched.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ platform: {} as Record<string, unknown>, workspace: null as Record<string, unknown> | null }));

vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => ({
    from: (table: string) => {
      const chain: Record<string, unknown> = {
        select: () => chain, eq: () => chain, order: () => chain, limit: () => chain,
        maybeSingle: async () => ({ data: table === 'platform_settings' ? h.platform : table === 'workspaces' ? h.workspace : null, error: null }),
      };
      return chain;
    },
  }),
}));

const { workspaceLocaleBeyondRegion } = await import('../../../server/services/ai-agent/workspaceLanguage.js');
const { firstMessageReplyLocale } = await import('../../../server/services/ai-agent/replyLanguage.js');
const { __resetPlatformRegionCache } = await import('../../../server/services/platformRegion.js');

const CONFIG = { supabaseUrl: 'x', supabaseServiceRoleKey: 'z' } as never;
const answered = (message: string) => firstMessageReplyLocale(CONFIG, 'ws-1', { allowed_locales: ['en', 'tr', 'fa'] }, message);

function platform(row: Record<string, unknown>) {
  h.platform = row;
  __resetPlatformRegionCache();
}

beforeEach(() => {
  h.workspace = { default_locale: 'fa' };
  platform({ region_mode: 'iran', active_locales: ['en', 'tr', 'fa'], default_locale: 'fa' });
});

describe('WebYar', () => {
  it('a Persian workspace answers in Persian, whatever the visitor writes in', async () => {
    for (const text of ['سفارشم کجاست؟', 'Where is my order?', 'Siparişim nerede?', 'ok']) expect(await answered(text), text).toBe('fa');
  });

  it('a workspace set to English answers in English, whatever the visitor writes in', async () => {
    h.workspace = { default_locale: 'en' };
    for (const text of ['سفارشم کجاست؟', 'Where is my order?', 'ok']) expect(await answered(text), text).toBe('en');
  });

  it('an unknown language, or none, is Persian', async () => {
    for (const default_locale of [null, '', 'de', 'ar']) {
      h.workspace = { default_locale };
      expect(await answered('Where is my order?')).toBe('fa');
    }
    h.workspace = null;
    expect(await answered('Where is my order?')).toBe('fa');
  });
});

describe('RESPOK', () => {
  it("answers in the visitor's language, whatever the workspace's own is", async () => {
    platform({ region_mode: 'multi', active_locales: ['en', 'tr', 'fa'], default_locale: 'en' });
    h.workspace = { default_locale: 'en' };
    expect(await answered('Siparişim nerede?')).toBe('tr');
    expect(await answered('سفارشم کجاست؟')).toBe('fa');
    expect(await answered('Where is my order?')).toBe('en');
    expect(await workspaceLocaleBeyondRegion(CONFIG, 'ws-1')).toBeNull();
  });

  it('with Persian as its one language stays in it', async () => {
    platform({ region_mode: 'multi', active_locales: ['fa'], default_locale: 'fa' });
    expect(await workspaceLocaleBeyondRegion(CONFIG, 'ws-1', 'en')).toBeNull();
  });
});
