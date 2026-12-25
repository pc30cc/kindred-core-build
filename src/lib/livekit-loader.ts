/**
 * Lazy local LiveKit client loader for the standalone Call Center
 * operator media console. Self-hosted, no CDN.
 *
 * Source: /widget/vendor/livekit-client.umd.min.js (served by frontend).
 * Idempotent: concurrent callers share the same in-flight promise.
 */

/** The build's types come from the npm package (types only: nothing of it is bundled here). */
type LiveKitModule = typeof import('livekit-client');

declare global {
  interface Window {
    LivekitClient?: LiveKitModule;
    LiveKit?: LiveKitModule;
  }
}

const LOCAL_SDK_PATH = '/widget/vendor/livekit-client.umd.min.js';

let inflight: Promise<LiveKitModule> | null = null;

function resolveExisting(): LiveKitModule | null {
  if (typeof window === 'undefined') return null;
  return window.LivekitClient || window.LiveKit || null;
}

export function loadLiveKitClient(): Promise<LiveKitModule> {
  const existing = resolveExisting();
  if (existing && existing.Room) return Promise.resolve(existing);
  if (inflight) return inflight;

  inflight = new Promise((resolve, reject) => {
    if (typeof document === 'undefined') {
      reject(new Error('livekit_client_load_failed'));
      return;
    }
    // A tag nobody waits for (no promise in flight) did not bring the client:
    // its events are over, so a new one is needed.
    document.querySelectorAll('script[data-livekit-loader="1"]').forEach((old) => old.remove());
    const s = document.createElement('script');
    s.src = LOCAL_SDK_PATH;
    s.async = true;
    s.defer = true;
    s.dataset.livekitLoader = '1';
    s.onload = () => {
      const lk = resolveExisting();
      if (!lk) return reject(new Error('livekit_client_load_failed'));
      if (!lk.Room) return reject(new Error('livekit_client_invalid'));
      resolve(lk);
    };
    s.onerror = () => reject(new Error('livekit_client_load_failed'));
    document.head.appendChild(s);
  });

  // Reset inflight on failure so retry is possible.
  inflight.catch(() => {
    inflight = null;
  });

  return inflight;
}