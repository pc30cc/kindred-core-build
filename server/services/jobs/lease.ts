/**
 * Keeps a claimed job's lease while it runs, whatever it is busy with: a step
 * with no heartbeat of its own (a slow site, a long write) would outlast the
 * lease, and the job would be claimed and run a second time beside it.
 */
import type { ServerConfig } from '../../config.js';
import { heartbeatJob } from './queue.js';

const MAX_BEAT_MS = 30_000;

/**
 * Returns the stop. A beat that fails is made up for by the next one; a lease
 * that is lost is not asked for again (the job's own heartbeats say so to it).
 */
export function keepLease(config: ServerConfig, lease: { jobId: string; workerId: string; lockTtlSeconds: number }): () => void {
  let beating = false;
  const timer = setInterval(() => {
    if (beating) return;
    beating = true;
    heartbeatJob(config, lease)
      .then((beat) => { if (beat.leaseLost) clearInterval(timer); })
      .catch(() => { /* the next beat tries again */ })
      .finally(() => { beating = false; });
  }, Math.min(MAX_BEAT_MS, (lease.lockTtlSeconds * 1000) / 3));
  timer.unref?.();
  return () => clearInterval(timer);
}
