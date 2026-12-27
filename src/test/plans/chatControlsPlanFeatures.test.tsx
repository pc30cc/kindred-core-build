/**
 * What the billing page says a plan gives of the chat's controls
 * (docs/visitor-widget/P6.md §3): each part by its name; the two mails only
 * once the platform sends visitors any, and the rating reminder only with the
 * AI, whose solved chats it is about.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

const h = vi.hoisted(() => ({ platform: { on: false } }));
vi.mock('../../../shared/visitorEmail', () => ({
  get VISITOR_EMAIL_FEATURES_ENABLED() { return h.platform.on; },
  VISITOR_EMAIL_TEMPLATE_OPTIONS: ['transcriptEmail'],
}));
vi.mock('@/hooks/useEdition', () => ({ useEdition: () => ({ features: { bale: true } }) }));
vi.mock('@/i18n', async (importOriginal) => ({
  ...await importOriginal<Record<string, unknown>>(),
  useTranslation: () => ({ locale: 'en', t: (key: string) => key }),
}));

const PARTS = ['widget_chat_menu', 'widget_chat_window', 'widget_end_chat', 'widget_chat_export', 'widget_rating_styles'];
const MAILS = ['widget_transcript_email', 'widget_rating_reminder'];

async function listed(plan: Record<string, unknown>): Promise<string[]> {
  vi.resetModules();
  const { default: PlanFeatures } = await import('@/pages/app/billing/account/PlanFeatures');
  cleanup();
  render(<PlanFeatures limits={{}} entitlements={plan} />);
  const more = screen.queryByRole('button');
  if (more) fireEvent.click(more);
  return screen.queryAllByRole('listitem').map((li) => String(li.textContent).replace('billing.plans.feat.', ''));
}
const all = Object.fromEntries([...PARTS, ...MAILS].map((key) => [key, true]));

beforeEach(() => { h.platform.on = false; });

describe('the chat\'s controls on a plan\'s card', () => {
  it('names the five parts, and neither mail while the platform sends visitors none', async () => {
    expect(await listed({ ...all, ai_assistant: true })).toEqual(['ai_assistant', ...PARTS]);
    expect(await listed({ widget_end_chat: true })).toEqual(['widget_end_chat']);
    expect(await listed({ widget_end_chat: false })).toEqual([]);
  });

  it('with the platform\'s mail on: the transcript, and the reminder where the plan has the AI', async () => {
    h.platform.on = true;
    expect(await listed({ ...all, ai_assistant: true })).toEqual(['ai_assistant', ...PARTS, ...MAILS]);
    expect(await listed(all)).toEqual([...PARTS, 'widget_transcript_email']);
  });
});
