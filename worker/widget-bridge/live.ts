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
  /** The step of the last frame saved. */
  private saved: BridgeLiveStep | undefined;
  private timer: ReturnType<typeof setInterval> | undefined;
  private pending: Promise<void> | undefined;
  private closed = false;
  private watched = false;
  private lastCheck = 0;
  constructor(private readonly store: BridgeStore, private readonly contact: LeasedContact, private readonly page: Page,
    private readonly intervalMs = 1500) {}

  start() {
    this.timer = setInterval(() => { void this.capture(); }, this.intervalMs);
    void this.capture();
  }

  mark(step: BridgeLiveStep) {
    if (this.closed || step === this.step) return;
    this.step = step;
    void this.capture(true);
  }

  get terminal() { return this.step === 'failed' || this.step === 'sent'; }

  async capture(force = false) {
    if (this.closed) return;
    if (this.pending) {
      const queued = this.step;
      await this.pending;
      if (!force || this.closed || queued !== this.step) return;
      if (this.capturing()) return this.pending;
    }
    this.pending = this.take(force).finally(() => { this.pending = undefined; });
    await this.pending;
  }

  private capturing() { return this.pending !== undefined; }

  private async take(force: boolean) {
    const step = this.step;
    try {
      if (force || Date.now() - this.lastCheck > 3000) {
        this.watched = await this.store.liveWatched(this.contact);
        this.lastCheck = Date.now();
      }
      if (!this.watched || this.page.isClosed()) return;
      const frame = await this.page.screenshot({ type: 'jpeg', quality: 55, scale: 'css', timeout: 4000, animations: 'allow' })
        .catch(() => null);
      await this.store.saveFrame(this.contact, step, frame && frame.length <= 1500000 ? frame : null);
      this.saved = step;
    } catch { /* the live view is best effort */ }
  }

  /** Flush the last transition before the browser closes, even if a slow
   * screenshot was still in flight when the session ended. */
  async stop(clear = true) {
    if (this.timer) clearInterval(this.timer);
    if (!clear && this.terminal) {
      // Usually on its way already: the next site does not wait for a second one.
      while (this.pending) await this.pending;
      if (this.saved !== this.step) await this.capture(true);
    }
    this.closed = true;
    await this.pending;
    if (clear) await this.store.clearFrame(this.contact).catch(() => {});
  }
}
