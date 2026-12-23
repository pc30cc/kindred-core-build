// @vitest-environment node
/**
 * Which worker loops an API process runs itself is what its operator set:
 * AI_SOURCE_SYNC_WORKER_INPROC is the source sync alone, the deprecated
 * AI_KB_WORKER_INPROC is that one and the intelligence worker. Code never
 * sets one of these flags: a value written by one start-up step is read by
 * the next as the operator's.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => { throw new Error('no database here'); } }));

const { getWorkerInfo, sourceSyncRunsInProcess } = await import('../../../server/services/ai-agent/sourceWorker.js');

afterEach(() => { vi.unstubAllEnvs(); });

describe('in-process source sync', () => {
  it.each([
    [{ AI_SOURCE_SYNC_WORKER_INPROC: '1' }, true],
    [{ AI_KB_WORKER_INPROC: '1' }, true],
    [{ AI_KB_INTELLIGENCE_WORKER_INPROC: '1' }, false],
    [{ AI_SOURCE_SYNC_WORKER_INPROC: '0' }, false],
    [{}, false],
  ])('%j: %s', (env, expected) => {
    for (const name of ['AI_SOURCE_SYNC_WORKER_INPROC', 'AI_KB_WORKER_INPROC', 'AI_KB_INTELLIGENCE_WORKER_INPROC']) vi.stubEnv(name, '');
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
    expect(sourceSyncRunsInProcess()).toBe(expected);
    expect(getWorkerInfo().inProcess).toBe(expected);
  });

  it('no server code sets a worker flag', () => {
    const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) return e.name === 'node_modules' || e.name === 'dist' ? [] : files(p);
      return p.endsWith('.ts') ? [p] : [];
    });
    const writers = ['server', 'worker'].flatMap((d) => files(path.join(process.cwd(), d)))
      .filter((p) => /process\.env\.\w+_INPROC\s*=(?!=)/.test(readFileSync(p, 'utf8')))
      .map((p) => path.relative(process.cwd(), p));
    expect(writers).toEqual([]);
  });
});
