import { describe, expect, it, vi } from 'vitest';
import { SITE_BUDGET_MS, withSiteDeadline } from '../../../worker/widget-bridge/index';

describe('widget bridge: one site never holds the campaign', () => {
  it('fails a site that never finishes, once, and calls onTimeout', async () => {
    vi.useFakeTimers();
    try {
      const onTimeout = vi.fn();
      const stuck = withSiteDeadline(new Promise<void>(() => {}), 1000, onTimeout);
      const outcome = expect(stuck).rejects.toThrow(/^site_timeout/);
      await vi.advanceTimersByTimeAsync(1000);
      await outcome;
      expect(onTimeout).toHaveBeenCalledTimes(1);
    } finally { vi.useRealTimers(); }
  });

  it('passes through work that finishes or fails in time', async () => {
    const onTimeout = vi.fn();
    await expect(withSiteDeadline(Promise.resolve('sent'), 1000, onTimeout)).resolves.toBe('sent');
    await expect(withSiteDeadline(Promise.reject(new Error('widget_offline')), 1000, onTimeout)).rejects.toThrow('widget_offline');
    expect(onTimeout).not.toHaveBeenCalled();
  });

  it('gives a site three minutes', () => {
    expect(SITE_BUDGET_MS).toBe(180_000);
  });
});
