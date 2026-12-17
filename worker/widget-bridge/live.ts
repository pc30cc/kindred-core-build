import type { Page } from '@playwright/test';
import type { BridgeStore, LeasedContact } from './store.js';

import type { BridgeLiveStep } from '../../shared/widgetBridge.js';
export type { BridgeLiveStep };

/**
 * The live view of one browser session: while a Super Admin of the inbox
 * watches, a JPEG of the page every ~1.5 s (and at once on each step) is
 * written over the inbox's single live row. Nothing is captured while nobody
 * watches; the frame is cleared when the session ends. A failed capture never
 * affects the session.
 */
export class LiveView {
  private step: BridgeLiveStep = 'opening';
  private timer: ReturnType<typeof setInterval> | undefined;
  private busy = false;
  private watched = false;
  private lastCheck = 0;
  constructor(private readonly store: BridgeStore, private readonly contact: LeasedContact, private readonly page: Page,
    private readonly intervalMs = 1500) {}

  start() {
    this.timer = setInterval(() => { void this.capture(); }, this.intervalMs);
    void this.capture();
  }

  mark(step: BridgeLiveStep) {
    if (step === this.step) return;
    this.step = step;
    void this.capture(true);
  }

  async capture(force = false) {
    if (this.busy) return;
    this.busy = true;
    try {
      if (force || Date.now() - this.lastCheck > 3000) {
        this.watched = await this.store.liveWatched(this.contact);
        this.lastCheck = Date.now();
      }
      if (!this.watched || this.page.isClosed()) return;
      const frame = await this.page.screenshot({ type: 'jpeg', quality: 55, scale: 'css', timeout: 4000, animations: 'allow' })
        .catch(() => null);
      await this.store.saveFrame(this.contact, this.step, frame && frame.length <= 1500000 ? frame : null);
    } catch { /* the live view is best effort */ }
    finally { this.busy = false; }
  }

  /** Stops capturing. A failed session keeps its last frame (step `failed`) so the watcher can see why; the reaper drops it a minute after nobody watches. */
  async stop(clear = true) {
    if (this.timer) clearInterval(this.timer);
    if (clear) await this.store.clearFrame(this.contact).catch(() => {});
  }
}
