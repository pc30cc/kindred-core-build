// @vitest-environment node
/**
 * Losing one database connection fails the query that was running on it and
 * nothing else: the process keeps running, and the next query (also one that
 * was already waiting for a free connection) gets a connection that works.
 *
 * Real PostgreSQL and real sockets; the pool goes through a small TCP proxy
 * where the test has to cut the line. Driven by TEST_DATABASE_URL; skipped
 * without it.
 */
import net from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import pg from 'pg';
import { DatabasePool, databaseSettings } from '../../../server/db/pool';

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;

/** Forwards to the test database, and can cut every open connection. */
async function startProxy(target: URL) {
  const open = new Set<net.Socket>();
  const server = net.createServer((client) => {
    const upstream = net.connect(Number(target.port || 5432), target.hostname);
    open.add(client);
    client.on('close', () => { open.delete(client); upstream.destroy(); });
    upstream.on('close', () => client.destroy());
    client.on('error', () => undefined);
    upstream.on('error', () => undefined);
    client.pipe(upstream).pipe(client);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = new URL(target);
  url.hostname = '127.0.0.1';
  url.port = String((server.address() as net.AddressInfo).port);
  return {
    url: url.toString(),
    cut(how: 'close' | 'reset') {
      for (const socket of open) {
        if (how === 'reset') socket.resetAndDestroy();
        else socket.destroy();
      }
    },
    async stop() {
      for (const socket of open) socket.destroy();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

suite('DatabasePool: a connection lost while a query runs', () => {
  let admin: pg.Client;
  let proxy: Awaited<ReturnType<typeof startProxy>>;
  let pool: DatabasePool | undefined;
  let warn: ReturnType<typeof vi.spyOn>;
  const uncaught: Error[] = [];
  const onUncaught = (err: Error) => { uncaught.push(err); };
  let runnerListeners: NodeJS.UncaughtExceptionListener[] = [];

  const openPool = (url: string, max: number, env: Record<string, string> = {}) =>
    (pool = new DatabasePool(databaseSettings({ DATABASE_URL: url, DATABASE_ROLE: 'none', DATABASE_POOL_MAX: String(max), ...env })!));
  const pidOf = async (p: DatabasePool) => (await p.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0].pid;
  const waitUntilSleeping = async (pid: number) => {
    await vi.waitFor(async () => {
      const { rows } = await admin.query(`SELECT 1 FROM pg_stat_activity WHERE pid = $1 AND wait_event = 'PgSleep'`, [pid]);
      expect(rows).toHaveLength(1);
    }, { timeout: 5000, interval: 25 });
  };

  beforeAll(async () => {
    admin = new pg.Client({ connectionString: DSN });
    await admin.connect();
    proxy = await startProxy(new URL(DSN!));
  });

  beforeEach(() => {
    warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    uncaught.length = 0;
    // What would end a worker is collected here instead of by the test runner.
    runnerListeners = process.listeners('uncaughtException');
    process.removeAllListeners('uncaughtException');
    process.on('uncaughtException', onUncaught);
  });

  afterEach(async () => {
    await pool?.end();
    pool = undefined;
    process.removeListener('uncaughtException', onUncaught);
    for (const listener of runnerListeners) process.on('uncaughtException', listener);
    warn.mockRestore();
  });

  afterAll(async () => {
    await proxy?.stop();
    await admin?.end();
  });

  it.each(['close', 'reset'] as const)('the line is cut (%s): only that query fails', async (how) => {
    const p = openPool(proxy.url, 2);
    const pid = await pidOf(p);
    const running = p.query('SELECT pg_sleep(20)').then(() => null, (err: Error) => err);
    await waitUntilSleeping(pid);
    proxy.cut(how);

    expect(await running).toBeInstanceOf(Error);
    await sleep(50); // the socket's last events
    expect(uncaught).toEqual([]);
    expect(await pidOf(p)).not.toBe(pid);
    await admin.query('SELECT pg_terminate_backend($1)', [pid]);
  });

  it('the server ends the session: a waiting query gets a fresh connection', async () => {
    const p = openPool(DSN!, 1);
    const pid = await pidOf(p);
    const running = p.query('SELECT pg_sleep(20)').then(() => null, (err: { code?: string }) => err.code);
    await waitUntilSleeping(pid);
    const waiting = pidOf(p);
    waiting.catch(() => undefined);
    await admin.query('SELECT pg_terminate_backend($1)', [pid]);

    expect(await running).toBe('57P01');
    expect(await waiting).not.toBe(pid);
    await sleep(50);
    expect(uncaught).toEqual([]);
  });

  it('an idle connection that is lost is dropped and reported once', async () => {
    const p = openPool(DSN!, 1);
    const pid = await pidOf(p);
    await admin.query('SELECT pg_terminate_backend($1)', [pid]);
    await vi.waitFor(() => expect(p.pool.totalCount).toBe(0), { timeout: 5000 });
    await sleep(50);

    expect(warn.mock.calls.filter((c) => String(c[0]).startsWith('[db]'))).toHaveLength(1);
    expect(uncaught).toEqual([]);
    expect(await pidOf(p)).not.toBe(pid);
  });

  it('a failed statement keeps its connection, a statement timeout included', async () => {
    const p = openPool(DSN!, 1, { DATABASE_STATEMENT_TIMEOUT_MS: '200' });
    const pid = await pidOf(p);
    await expect(p.query('SELECT 1/0')).rejects.toMatchObject({ code: '22012' });
    await expect(p.query('SELECT pg_sleep(20)')).rejects.toMatchObject({ code: '57014' });
    expect(await pidOf(p)).toBe(pid);
  });
});
