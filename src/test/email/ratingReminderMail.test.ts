// @vitest-environment node
/**
 * The last step of the rating reminder (server/services/visitorRatingReminder.ts):
 * with the platform's switch off nothing reaches the queue, whoever calls;
 * with it on, one mail per closed line, with the site and the way out and
 * nothing of the chat.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  platform: { on: true },
  enqueue: vi.fn(async (_config: unknown, _request: unknown, _opts: unknown): Promise<{ queued: boolean; id?: string; error?: string }> => ({ queued: true, id: 'q1' })),
}));
vi.mock('../../../shared/visitorEmail', () => ({
  get VISITOR_EMAIL_FEATURES_ENABLED() { return h.platform.on; },
  VISITOR_EMAIL_TEMPLATE_OPTIONS: ['transcriptEmail'],
}));
vi.mock('../../../server/services/email/outbox.js', () => ({ enqueueEmail: h.enqueue }));

import { queueRatingReminder, type RatingReminderMail } from '../../../server/services/visitorRatingReminder';
import { RATING_MAIL_WORDS } from '../../../shared/ratingMailWords';

const config = {} as never;
const until = new Date('2026-12-28T00:00:00Z');
const mail = (over: Partial<RatingReminderMail> = {}): RatingReminderMail => ({
  workspaceId: 'w1', closedLineId: 'line-1', to: 'visitor@mail.test', workspace: 'فروشگاه', site: 'shop.test', url: 'https://shop.test/',
  locale: 'fa', stopUrl: 'https://api.test/api/visitor-email/unsubscribe/token', until, ...over,
});

beforeEach(() => { h.platform.on = true; h.enqueue.mockReset(); h.enqueue.mockResolvedValue({ queued: true, id: 'q1' }); });

describe('queueRatingReminder', () => {
  it('queues nothing while the platform sends visitors no such mail', async () => {
    h.platform.on = false;
    expect(await queueRatingReminder(config, mail())).toBe('off');
    expect(h.enqueue).not.toHaveBeenCalled();
  });

  it.each(['fa', 'en', 'tr'] as const)('%s: one mail for the closed line, in time, with the way out', async (locale) => {
    expect(await queueRatingReminder(config, mail({ locale }))).toBe('queued');
    expect(h.enqueue).toHaveBeenCalledTimes(1);
    const [, request, opts] = h.enqueue.mock.calls[0];
    expect(opts).toEqual({ dedupeKey: 'rating_reminder:line-1', expiresAt: until });
    expect(request).toMatchObject({
      workspaceId: 'w1', to: 'visitor@mail.test', templateSlug: 'visitor_rating_reminder', category: 'notification', locale,
      subject: RATING_MAIL_WORDS[locale].subject.replace('{site}', 'shop.test'),
      templateData: { workspace: 'فروشگاه', site: 'shop.test', action_url: 'https://shop.test/' },
      listUnsubscribe: { url: 'https://api.test/api/visitor-email/unsubscribe/token' },
    });
    const { footer } = request as { footer: { html: string; text: string } };
    expect(footer.text).toContain('https://api.test/api/visitor-email/unsubscribe/token');
    expect(request).not.toHaveProperty('visitorLanguage');
  });

  it('a queue that is away is tried again; a refused mail is not', async () => {
    h.enqueue.mockResolvedValue({ queued: false, error: 'outbox_unavailable' });
    await expect(queueRatingReminder(config, mail())).rejects.toThrow(/could not be queued/);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    h.enqueue.mockResolvedValue({ queued: false, error: 'invalid_recipient' });
    expect(await queueRatingReminder(config, mail())).toBe('not_queued');
    expect(warn.mock.calls.flat().join(' ')).not.toContain('visitor@mail.test');
    warn.mockRestore();
  });
});
