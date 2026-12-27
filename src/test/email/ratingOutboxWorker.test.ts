// @vitest-environment node
/**
 * The mail queue in a process of its own (WORKER_KIND=email-outbox,
 * worker/index.ts) asks the same last look before it sends as the backend's
 * loop (server/services/email/deliveryChecks.ts): the services that have one
 * are loaded, and have registered it, before the first mail is taken.
 *
 * The worker's own entry runs here, as its container starts it, with the
 * database's answer, the configuration and the queue's loop stood in for.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const queue = vi.hoisted(() => ({
  looks: [] as string[],
  /** The looks there were when the queue's loop was started. */
  startedWith: [] as string[][],
}));
vi.mock('../../../server/db/status.js', async (orig) => ({ ...(await orig<object>()), waitForDatabase: async () => undefined }));
vi.mock('../../../server/config.js', async (orig) => ({ ...(await orig<object>()), loadConfig: () => ({}) }));
vi.mock('../../../server/services/email/deliveryChecks.js', () => ({
  registerDeliveryCheck: (slug: string) => { queue.looks.push(slug); },
  withdrawnReason: async () => null,
}));
vi.mock('../../../server/services/email/outbox.js', async (orig) => ({
  ...(await orig<object>()), startEmailOutboxWorker: () => { queue.startedWith.push([...queue.looks].sort()); },
}));

const EVENTS = ['unhandledRejection', 'uncaughtException', 'exit'] as const;

describe('the mail queue in a process of its own', () => {
  let folder: string;
  const before = new Map<string, unknown[]>();

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'mail-worker-'));
    vi.stubEnv('WORKER_KIND', 'email-outbox');
    vi.stubEnv('WORKER_HEALTH_FILE', join(folder, 'health'));
    vi.stubEnv('DATABASE_POOL_MAX', '1');
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    for (const event of EVENTS) before.set(event, process.listeners(event as 'exit'));
  });
  afterEach(() => {
    for (const event of EVENTS) {
      for (const listener of process.listeners(event as 'exit')) if (!before.get(event)!.includes(listener)) process.removeListener(event, listener);
    }
    vi.useRealTimers();
    vi.unstubAllEnvs();
    rmSync(folder, { recursive: true, force: true });
  });

  it('has the last look of the reply mail and of the rating reminder before it takes a mail', async () => {
    await import('../../../worker/index');
    await vi.waitFor(() => expect(queue.startedWith).toHaveLength(1), { timeout: 20_000 });
    expect(queue.startedWith).toEqual([['visitor_rating_reminder', 'visitor_reply_notice']]);
  }, 30_000);
});
