// @vitest-environment node
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import type { Queryable } from '../../../server/db/postgrest/types.js';

/** The worker's own loop over the real queue, with a browser and a widget that only answer. */
const world = vi.hoisted(() => ({
  pool: null as unknown as Queryable & { end: () => Promise<void> },
  onQuery: (_sql: string) => {},
  /** Throws for a query the database never got (it is restarting). */
  beforeQuery: (_sql: string) => {},
  crash: () => {},
  open: async (_url: string) => {},
  /** The browser's storage, read each time a visit saves its session. */
  storage: async () => ({ cookies: [], origins: [] }),
  adapter: null as unknown as { prepare: () => Promise<void>; send: (body: string) => Promise<boolean>; receive: () => Promise<Array<{ key: string; body: string }>> },
}));
vi.mock('@playwright/test', () => ({ chromium: { launch: async () => {
  let connected = true;
  world.crash = () => { connected = false; };
  const pages = new Set<(err: Error) => void>();
  return {
    isConnected: () => connected, version: () => '131.0.0.0',
    close: async () => { connected = false; for (const end of pages) end(new Error('Target page, context or browser has been closed')); },
    newContext: async () => {
      let end!: (err: Error) => void;
      const closed = new Promise<never>((_, reject) => { end = reject; });
      closed.catch(() => {}); pages.add(end);
      return {
        on: () => {}, close: async () => { end(new Error('Target page, context or browser has been closed')); pages.delete(end); },
        storageState: () => world.storage(),
        newPage: async () => ({ on: () => {}, setDefaultTimeout: () => {}, isClosed: () => false, waitForLoadState: async () => {},
          goto: (url: string) => Promise.race([world.open(url), closed]) }),
      };
    },
  };
} } }));
vi.mock('../../../server/services/widgetBridge/config.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../../server/services/widgetBridge/config.js')>(), bridgePool: () => world.pool,
}));
vi.mock('../../../worker/widget-bridge/targetGuard.js', () => ({ guardBridgePage: async () => () => {} }));
vi.mock('../../../worker/widget-bridge/adapters.js', () => ({ makeAdapter: async () => world.adapter }));
import { DATABASE_WAIT_MS, startWidgetBridgeWorker } from '../../../worker/widget-bridge/index.js';

// Each test runs the real loop, whose own pauses add up on a busy machine.
vi.setConfig({ testTimeout: 20000 });

const owner = '00000000-0000-4000-8000-000000000001';
const workspace = '00000000-0000-4000-8000-000000000002';
let db: PGlite;
beforeAll(async () => {
  db = new PGlite();
  await db.exec(readFileSync(new URL('../../../deploy/widget-bridge/schema.sql', import.meta.url), 'utf8'));
  world.pool = {
    query: async <R>(sql: string, values?: unknown[]) => {
      world.beforeQuery(sql);
      const result = await db.query<R>(sql, values); world.onQuery(sql);
      return { rows: result.rows, rowCount: result.affectedRows || 0 };
    },
    end: async () => {},
  };
}, 30000);
afterAll(async () => { await db?.close(); });

/** Starts the worker and answers what SIGTERM would call, without a signal in this process. */
let ended: Promise<void> | undefined;
let stop = () => {};
function start() {
  const once = process.once.bind(process);
  vi.spyOn(process, 'once').mockImplementation(((event: string, listener: () => void) => {
    if (event === 'SIGTERM') stop = listener; else if (event !== 'SIGINT') once(event as never, listener as never);
    return process;
  }) as never);
  return ended = startWidgetBridgeWorker();
}
beforeEach(async () => {
  vi.stubEnv('WIDGET_BRIDGE_ENABLED', '1'); vi.stubEnv('WIDGET_BRIDGE_APP_ID', 'webyar');
  vi.stubEnv('WIDGET_BRIDGE_DATABASE_URL', 'postgresql://bridge@bridge-db/widget_bridge');
  vi.stubEnv('WIDGET_BRIDGE_ENCRYPTION_KEY', 'e'.repeat(64));
  vi.spyOn(console, 'log').mockImplementation(() => {}); vi.spyOn(console, 'warn').mockImplementation(() => {});
  world.onQuery = () => {}; world.beforeQuery = () => {}; world.open = async () => {};
  world.adapter = { prepare: vi.fn(async () => {}), send: vi.fn(async () => true), receive: vi.fn(async () => []) };
  await db.exec('TRUNCATE widget_bridge_settings CASCADE');
  await db.query('INSERT INTO widget_bridge_settings(app_id,owner_id,workspace_id,enabled,interval_seconds) VALUES($1,$2,$3,true,0)', ['webyar', owner, workspace]);
});
afterEach(async () => { stop(); await ended?.catch(() => {}); stop = () => {}; ended = undefined; vi.unstubAllEnvs(); vi.restoreAllMocks(); });

/** One site with one queued message: a campaign's, or one written in the inbox. */
async function site(kind: 'campaign' | 'written', app = 'webyar') {
  const [contact, batch] = [randomUUID(), randomUUID()];
  await db.query('INSERT INTO widget_bridge_contacts(id,app_id,owner_id,workspace_id,name,url,enabled) VALUES($1,$2,$3,$4,$5,$6,true)',
    [contact, app, owner, workspace, 'shop.example.com', 'https://shop.example.com/']);
  if (kind === 'campaign') await db.query(`INSERT INTO widget_bridge_batches(id,app_id,owner_id,workspace_id,body,sites,request_hash,interval_seconds,auto)
    VALUES($1,$2,$3,$4,'Hi','["https://shop.example.com/"]','h',0,true)`, [batch, app, owner, workspace]);
  await db.query(`INSERT INTO widget_bridge_messages(contact_id,direction,body,delivery,dedupe_key,batch_id,batch_position)
    VALUES($1,'outbound','Hi','queued','k',$2,$3)`, [contact, kind === 'campaign' ? batch : null, kind === 'campaign' ? 1 : null]);
  return contact;
}
const message = async () => (await db.query<{ delivery: string; error: string | null }>('SELECT delivery,error FROM widget_bridge_messages')).rows[0];
const contactRow = async () => (await db.query<{ lease_owner: string | null; last_error: string | null; enabled: boolean }>('SELECT lease_owner,last_error,enabled FROM widget_bridge_contacts')).rows[0];

describe('stopping the bridge worker during a visit', () => {
  it.each(['campaign', 'written'] as const)('keeps a %s message queued while its site was still opening', async kind => {
    await site(kind);
    world.open = () => { stop(); return new Promise<void>(() => {}); };
    await start();
    expect(await message()).toEqual({ delivery: 'queued', error: null });
    expect(await contactRow()).toEqual({ lease_owner: null, last_error: null, enabled: true });
  });
  it.each(['campaign', 'written'] as const)('puts a %s message back when the widget was ready and nothing was sent yet', async kind => {
    await site(kind);
    world.onQuery = sql => { if (sql.includes("SET delivery='preparing'")) stop(); };
    await start();
    expect(world.adapter.send).not.toHaveBeenCalled();
    expect(await message()).toEqual({ delivery: 'queued', error: null });
    expect(await contactRow()).toEqual({ lease_owner: null, last_error: null, enabled: true });
  });
  it('never puts back a message that was already leaving', async () => {
    await site('campaign');
    world.adapter.send = vi.fn(async () => { stop(); throw new Error('Target page, context or browser has been closed'); });
    await start();
    expect((await message()).delivery).toBe('uncertain');
  });
  it('keeps the message queued when the worker itself ends, its database gone for minutes', async () => {
    await site('campaign');
    world.open = () => {
      let now = Date.now() + 11_000;
      vi.spyOn(Date, 'now').mockImplementation(() => now);
      world.onQuery = sql => { if (sql.includes('watch_until<now()')) { now += DATABASE_WAIT_MS + 1; throw new Error('connection terminated'); } };
      return new Promise<void>(() => {});
    };
    await expect(start()).rejects.toThrow('connection terminated');
    expect(await message()).toEqual({ delivery: 'queued', error: null });
  });
  it('fails a site whose visit took the browser down, so it is not visited for ever', async () => {
    await site('campaign');
    world.open = () => { world.crash(); return new Promise<void>(() => {}); };
    await expect(start()).rejects.toThrow('browser_disconnected');
    expect((await message()).delivery).toBe('failed');
  });
  it('still fails a site that failed on its own', async () => {
    await site('campaign');
    world.open = async () => { throw new Error('net::ERR_NAME_NOT_RESOLVED'); };
    void start();
    await vi.waitFor(async () => expect(await message()).toEqual({ delivery: 'failed', error: 'widget_connection_failed' }), 15000);
  });
});

describe('once the message is in the widget', () => {
  // RESPOK's campaigns drop each site's session at the end of its visit, so
  // reading the browser's storage again only keeps the next site waiting.
  it.each([
    ['respok', 'campaign', 0], ['respok', 'written', 2], ['webyar', 'campaign', 2],
  ] as const)('%s, a %s message: the session is read %i more times', async (app, kind, reads) => {
    vi.stubEnv('WIDGET_BRIDGE_APP_ID', app);
    if (app !== 'webyar') await db.query('INSERT INTO widget_bridge_settings(app_id,owner_id,workspace_id,enabled,interval_seconds) VALUES($1,$2,$3,true,0)', [app, owner, workspace]);
    await site(kind, app);
    world.storage = vi.fn(async () => ({ cookies: [], origins: [] }));
    let before = -1;
    world.adapter.send = vi.fn(async () => { before = vi.mocked(world.storage).mock.calls.length; return true; });
    void start();
    await vi.waitFor(async () => {
      expect(await message()).toEqual({ delivery: 'sent', error: null });
      expect((await contactRow()).lease_owner).toBeNull();
    }, 15000);
    // Whatever happens afterwards, the visitor was saved before the message could leave.
    expect(before).toBeGreaterThan(0);
    expect(vi.mocked(world.storage).mock.calls.length - before).toBe(reads);
  });
});

describe('a short database restart', () => {
  // The two queries of the worker's own loop: the reap and the claim.
  it.each([['reap', 'watch_until<now()'], ['claim', 'WITH candidate']])('at a %s: the worker goes on and visits the site once it is back', async (_name, part) => {
    await site('campaign');
    let failed = 0;
    world.beforeQuery = sql => { if (sql.includes(part) && failed < 3) { failed++; throw new Error('Connection terminated unexpectedly'); } };
    void start();
    await vi.waitFor(async () => expect((await message()).delivery).toBe('sent'), 15000);
    expect(failed).toBe(3);
    // Said once, not at every try.
    expect(vi.mocked(console.warn).mock.calls.filter(([line]) => String(line).includes('Connection terminated'))).toHaveLength(1);
  });
  it('during a visit: the visit goes on, its site still held', async () => {
    await site('campaign');
    let renewals = 0;
    world.beforeQuery = sql => {
      if (/SET lease_until=now\(\)\+interval '45 seconds',last_seen_at/.test(sql) && ++renewals === 1) throw new Error('Connection terminated unexpectedly');
    };
    world.open = async () => { await vi.waitFor(() => expect(renewals).toBeGreaterThan(0), 15000); await new Promise(resolve => setTimeout(resolve, 200)); };
    void start();
    await vi.waitFor(async () => expect((await message()).delivery).toBe('sent'), 15000);
    expect(await contactRow()).toMatchObject({ last_error: null });
  });
});

describe('a reply check asked for while the worker is on the site', () => {
  it('is served by a visit that reads the replies', async () => {
    const id = await site('written');
    let visits = 0;
    world.open = async () => {
      if (++visits === 1) await db.query('UPDATE widget_bridge_contacts SET check_requested_at=now() WHERE id=$1', [id]);
    };
    world.adapter.receive = vi.fn(async () => [{ key: 'r1', body: 'An answer' }]);
    void start();
    const replies = async () => (await db.query<{ body: string }>("SELECT body FROM widget_bridge_messages WHERE direction='inbound'")).rows;
    await vi.waitFor(async () => {
      expect(await replies()).toEqual([{ body: 'An answer' }]);
      expect((await db.query('SELECT 1 FROM widget_bridge_contacts WHERE checked_at>=check_requested_at')).rows).toHaveLength(1);
    }, 15000);
    expect(visits).toBe(2);
  });
});
