/**
 * What the Inbox says when the AI could not do what the operator asked: the
 * used-up AI credit is one sentence in "Say it now", "AI reply now" and the
 * reply suggestion, and no reason of the machine is ever printed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const h = vi.hoisted(() => ({
  toasts: [] as Array<{ title?: string; description?: string }>,
  sayNow: null as null | (() => Promise<unknown>),
  replyNow: null as null | (() => Promise<unknown>),
}));
vi.mock('@/i18n', async (orig) => ({ ...(await orig<typeof import('@/i18n')>()), useTranslation: () => ({ t: (k: string) => k, locale: 'fa', dir: 'rtl' }) }));
vi.mock('@/hooks/use-toast', () => ({ toast: (o: { title?: string; description?: string }) => { h.toasts.push(o); } }));
vi.mock('@/lib/toast', () => ({ toast: { error: (title: string, more?: object) => { h.toasts.push({ title, ...more }); } } }));
vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => ({ user: { id: 'me' } }) }));
vi.mock('@/hooks/useWorkspace', () => ({ useCurrentWorkspace: () => ({ id: 'ws-1', slug: 'shop' }) }));
vi.mock('@/hooks/useWorkspaceRole', async (orig) => ({ ...(await orig<Record<string, unknown>>()), useWorkspaceRole: () => ({ data: 'owner' }) }));
vi.mock('@/lib/ai-agent-api', () => ({
  aiAgentApi: {
    getReplyNowEligibility: async () => ({ eligible: true, reason: null }),
    aiSayNow: () => h.sayNow!(),
    aiReplyNow: () => h.replyNow!(),
  },
}));

import { GuidanceComposer } from '@/components/inbox/GuidanceComposer';
import { clearComposerDrafts } from '@/lib/composerDrafts';
import en from '@/i18n/locales/en';
import fa from '@/i18n/locales/fa';
import tr from '@/i18n/locales/tr';

const NO_CREDIT = 'inbox.aiAssist.errNoCredit';
const show = () => render(
  <MemoryRouter>
    <GuidanceComposer workspaceId="ws-1" conversationId="c-1" customer={{ name: 'Sara', channel: null }} onScreen />
  </MemoryRouter>,
);
async function pressSayNow() {
  show();
  fireEvent.click(screen.getByRole('button', { name: 'inbox.guidance.modeSayNow' }));
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'it ships tomorrow' } });
  fireEvent.click(screen.getByRole('button', { name: 'inbox.guidance.sayNowAction' }));
  await waitFor(() => expect(h.toasts).toHaveLength(1));
}
async function pressReplyNow() {
  show();
  fireEvent.click(screen.getByRole('button', { name: 'inbox.guidance.replyNow' }));
  await waitFor(() => expect(h.toasts).toHaveLength(1));
}

beforeEach(() => { h.toasts.length = 0; clearComposerDrafts(); });
afterEach(cleanup);

describe('the AI could not do what the operator asked', () => {
  it('"Say it now" without AI credit says so', async () => {
    h.sayNow = async () => { throw new Error('ai_allowance_exhausted'); };
    await pressSayNow();
    expect(h.toasts[0]).toMatchObject({ title: 'inbox.replyRefused.notSentTo', description: `${NO_CREDIT} inbox.replyRefused.back` });
  });

  it('"Say it now" in a chat the AI no longer has says so', async () => {
    h.sayNow = async () => { throw new Error('not_ai_managed'); };
    await pressSayNow();
    expect(h.toasts[0].description).toBe('inbox.guidance.blockedNotAiManaged inbox.replyRefused.back');
  });

  it.each([
    ['no_credits', NO_CREDIT],
    ['model_failed', 'aiAgent.codes.handoffReason.model_failed'],
    ['AI balance exhausted for this workspace', undefined],
  ])('"AI reply now" that sent nothing because of %s', async (reason, words) => {
    h.replyNow = async () => ({ action: 'failed', reason });
    await pressReplyNow();
    expect(h.toasts[0].title).toBe('inbox.guidance.replyNowNoReply');
    expect(h.toasts[0].description).toBe(words);
  });

  it('the sentence speaks of the credit and of who can add some, not of a suggestion', () => {
    for (const messages of [fa, en, tr]) {
      expect(messages.inbox.aiAssist.errNoCredit).not.toMatch(/پیشنهاد|suggestion|öneri/);
      expect(messages.inbox.aiAssist.errNoCredit).toMatch(/صورتحساب|Billing|Faturalama/);
    }
  });
});
