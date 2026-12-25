/**
 * The box that steers the AI, or has it say something to the visitor: what is
 * said when it fails, and whose words are left in it.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { GuidanceComposer } from '@/components/inbox/GuidanceComposer';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';
import { AiAgentApiError } from '@/lib/ai-agent/client';

const ai = vi.hoisted(() => ({ aiReplyNow: vi.fn(), aiSayNow: vi.fn(), getReplyNowEligibility: async () => ({ eligible: true }) }));
const toastError = vi.hoisted(() => vi.fn());
vi.mock('@/lib/ai-agent-api', () => ({ aiAgentApi: ai }));
vi.mock('@/lib/toast', () => ({ toast: { error: toastError } }));
vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => ({ user: { id: 'me' } }) }));
vi.mock('@/hooks/useWorkspace', () => ({ useCurrentWorkspace: () => ({ id: 'ws-1', slug: 'shop' }) }));
vi.mock('@/hooks/useWorkspaceRole', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  useWorkspaceRole: () => ({ data: 'owner' }),
}));

const { guidance, replyRefused } = en.inbox;
const composer = (conversationId: string) => (
  <I18nProvider initialLocale="en" initialTranslations={en}>
    <MemoryRouter><GuidanceComposer workspaceId="ws-1" conversationId={conversationId} customer={{ name: 'Sara', channel: 'telegram' }} onScreen /></MemoryRouter>
  </I18nProvider>
);
const box = () => screen.getByRole<HTMLTextAreaElement>('textbox');
const write = (text: string) => fireEvent.change(box(), { target: { value: text } });
const press = (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });

beforeEach(() => { vi.clearAllMocks(); });
afterEach(cleanup);

it('says that what was written is back only when something was written', async () => {
  ai.aiReplyNow.mockRejectedValue(new Error('request_failed_500'));
  await act(async () => { render(composer('c1')); });
  await press(guidance.replyNow);
  expect(toastError).toHaveBeenLastCalledWith(guidance.replyNowFailed, expect.objectContaining({ description: undefined }));
  write('Offer 10% off');
  await press(guidance.replyNow);
  expect(toastError).toHaveBeenLastCalledWith(guidance.replyNowFailed, expect.objectContaining({ description: replyRefused.back }));
  expect(box().value).toBe('Offer 10% off');
});

const failure = (status: number, code: string, body: unknown) => new AiAgentApiError({ message: code, status, code, body, url: '', method: 'POST' });
it.each([
  ['was lost: not called a failure, and the same request when it is asked again', failure(0, 'network_error', null), replyRefused.lost, true, ''],
  ['was a refusal: another request, for the server only repeats its answer', failure(409, 'handoff_in_progress', { error: 'handoff_in_progress' }), guidance.replyNowFailed, false, guidance.blockedHandoff],
])('"AI reply now" whose answer %s; an edited instruction is always another', async (what, error, said, same, why) => {
  ai.aiReplyNow.mockRejectedValue(error);
  await act(async () => { render(composer(what)); });
  write('Offer 10% off');
  await press(guidance.replyNow);
  expect(toastError).toHaveBeenLastCalledWith(said, expect.objectContaining({ description: [why, replyRefused.back].filter(Boolean).join(' ') }));
  await press(guidance.replyNow);
  write('Offer 20% off');
  await press(guidance.replyNow);
  const asked = ai.aiReplyNow.mock.calls.map(([, request]) => request);
  expect(asked.map(({ body }) => body)).toEqual(['Offer 10% off', 'Offer 10% off', 'Offer 20% off']);
  const [first, again, edited] = asked.map(({ idempotencyKey }) => idempotencyKey);
  expect(again === first).toBe(same);
  expect(edited).not.toBe(again);
});

it('an answer leaves alone what was written since, here and in another conversation', async () => {
  let give: () => void;
  ai.aiSayNow.mockReturnValue(new Promise<void>((resolve) => { give = resolve; }));
  const { rerender } = await act(async () => render(composer('c1')));
  fireEvent.click(screen.getByRole('button', { name: guidance.modeSayNow }));
  write('Your order is on its way');
  await press(guidance.sayNowAction);
  expect(ai.aiSayNow).toHaveBeenCalledWith('c1', expect.objectContaining({ body: 'Your order is on its way' }));
  write('Offer 10% off');
  await act(async () => { rerender(composer('c2')); });
  write('We open at nine');
  await act(async () => { give(); });
  expect(box().value).toBe('We open at nine');
  await act(async () => { rerender(composer('c1')); });
  expect(box().value).toBe('Offer 10% off');
});
