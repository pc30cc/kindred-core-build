/**
 * An invitation's delivery, as the panel tells it: every status and error
 * code the outbox stores (wi_complete_invitation_job and
 * server/services/invitations/worker.ts) has its words, a message that could
 * not be sent is listed with its reason and what to do, and a link rotation
 * whose answer was lost can be asked again.
 */
import { readFileSync } from 'node:fs';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import en from '@/i18n/locales/en';

vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => ({ user: { id: 'me' } }) }));
const lookup = (key: string) =>
  key.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], en);
vi.mock('@/i18n', () => {
  const t = (key: string) => { const v = lookup(key); return typeof v === 'string' ? v : key; };
  return { useI18n: () => ({ locale: 'en', dir: 'ltr', t }), useTranslation: () => ({ locale: 'en', dir: 'ltr', t }) };
});
const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }));
vi.mock('@/lib/toast', () => ({ toast }));

import { InvitationManagement } from '@/features/invitations/InvitationManagement';

const INVITATION = {
  id: 'inv-1', status: 'pending', role: 'viewer', member_type: 'staff', first_name: 'Sara', last_name: 'X',
  invited_email_normalized: 'sara@example.test', expires_at: null, created_at: '2026-12-01T00:00:00Z', notification_generation: 1,
};
type Delivery = { channel: string; status: string; error_code?: string | null };

let deliveries: Delivery[];
let rotations: string[];
let rotateAnswers: Array<{ status: number; body: unknown }>;
let listReads: number;
let createAnswer: { status: number; body: unknown };

beforeEach(() => {
  deliveries = [];
  rotations = [];
  rotateAnswers = [];
  listReads = 0;
  createAnswer = { status: 409, body: { error: 'OPERATION_COMMITTED_LINK_NOT_REPLAYABLE' } };
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const answer = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    if (url.includes('workspace-members')) return answer({ members: [{ user_id: 'me', role: 'owner' }] });
    if (url.endsWith('/rotate-link')) {
      rotations.push(JSON.parse(String(init?.body)).requestId);
      const next = rotateAnswers.shift()!;
      return answer(next.body, next.status);
    }
    if (init?.method === 'POST') return answer(createAnswer.body, createAnswer.status);
    if (url.includes('/workspace-invitations/inv-1')) {
      return answer({
        invitation: INVITATION,
        departmentIds: [],
        deliveries: deliveries.map((d, i) => ({ id: `d-${i}`, attempt_number: 1, ...d })),
      });
    }
    listReads += 1;
    return answer({ invitations: [INVITATION] });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

async function mount() {
  render(
    <MemoryRouter>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <InvitationManagement workspaceId="ws-1" mode="staff" />
      </QueryClientProvider>
    </MemoryRouter>,
  );
  await screen.findByTestId('invitation-details-toggle');
}

async function detail(rows: Delivery[]): Promise<HTMLElement> {
  deliveries = rows;
  await mount();
  fireEvent.click(screen.getByTestId('invitation-details-toggle'));
  return screen.findByTestId('invitation-detail');
}

describe('a message that could not be sent', () => {
  for (const [status, code] of [
    ['permanently_failed', 'EMAIL_SEND_FAILED'],
    ['unconfigured', 'EMAIL_PROVIDER_UNCONFIGURED'],
    ['derivation_key_unavailable', 'DERIVATION_KEY_UNAVAILABLE'],
  ] as const) {
    it(`${status}: the status, the reason and the advice, in words`, async () => {
      const box = await detail([{ channel: 'email', status, error_code: code }, { channel: 'email', status: 'queued' }]);
      expect(screen.getByTestId('invitation-delivery-failures')).toHaveTextContent(en.invitations.deliveryFailureHint);
      expect(box).toHaveTextContent((en.invitations.delivery as Record<string, string>)[status]);
      expect(box).toHaveTextContent((en.invitations.deliveryError as Record<string, string>)[code]);
      expect(box.textContent).not.toMatch(/invitations\./);
    });
  }

  it('an SMS vendor code and the confirmation code\'s own channel read as words too', async () => {
    const box = await detail([
      { channel: 'sms', status: 'permanently_failed', error_code: 'some_vendor_code' },
      { channel: 'otp_email', status: 'permanently_failed', error_code: 'OTP_SEND_FAILED' },
    ]);
    expect(box).toHaveTextContent(en.invitations.deliveryError.SMS_SEND_FAILED);
    expect(box).toHaveTextContent(en.invitations.deliveryError.OTP_SEND_FAILED);
    expect(box.textContent).not.toMatch(/invitations\.|some_vendor_code/);
  });

  it('a message still being retried, or sent since, is not listed as failed', async () => {
    const box = await detail([
      { channel: 'email', status: 'provider_accepted' },
      { channel: 'email', status: 'permanently_failed', error_code: 'EMAIL_SEND_FAILED' },
      { channel: 'sms', status: 'retrying', error_code: 'SMS_SEND_FAILED' },
    ]);
    expect(screen.queryByTestId('invitation-delivery-failures')).toBeNull();
    expect(box).toHaveTextContent(en.invitations.delivery.retrying);
  });
});

it('every error code the worker stores has its own text', () => {
  const worker = readFileSync('server/services/invitations/worker.ts', 'utf8');
  const codes = new Set(worker.match(/'[A-Z]+(?:_[A-Z]+)+'/g)?.filter((c) => new RegExp(`errorCode:[^\\n]*${c}`).test(worker))
    .map((c) => c.slice(1, -1)));
  expect(codes.size).toBeGreaterThan(6);
  expect([...codes].filter((c) => !(c in en.invitations.deliveryError))).toEqual([]);
});

describe('a one-time link whose answer was lost', () => {
  async function rotate() {
    fireEvent.keyDown(screen.getByTestId('invitation-actions'), { key: 'Enter' });
    fireEvent.click(await screen.findByTestId('invitation-rotate'));
  }

  it('rotating again after "already created" is a new request and gives a link', async () => {
    rotateAnswers = [
      { status: 409, body: { error: 'OPERATION_COMMITTED_LINK_NOT_REPLAYABLE' } },
      { status: 200, body: { manualLink: 'https://panel.example.test/invite#t' } },
    ];
    await mount();
    await rotate();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(en.invitations.errors.OPERATION_COMMITTED_LINK_NOT_REPLAYABLE));
    await rotate();
    expect(await screen.findByTestId('invitation-manual-link')).toHaveValue('https://panel.example.test/invite#t');
    expect(rotations[1]).not.toBe(rotations[0]);
  });

  it('another failure is retried under the same request id', async () => {
    rotateAnswers = [
      { status: 500, body: { error: 'INTERNAL_ERROR' } },
      { status: 200, body: { manualLink: 'https://panel.example.test/invite#t' } },
    ];
    await mount();
    await rotate();
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    await rotate();
    await screen.findByTestId('invitation-manual-link');
    expect(rotations[1]).toBe(rotations[0]);
  });

  it('a created invitation shows in the list, where its link is rotated', async () => {
    await mount();
    fireEvent.click(screen.getByTestId('invitation-create-button'));
    fireEvent.change(await screen.findByTestId('invitation-first-name'), { target: { value: 'Sara' } });
    fireEvent.change(screen.getByTestId('invitation-last-name'), { target: { value: 'X' } });
    fireEvent.change(screen.getByTestId('invitation-email'), { target: { value: 'sara@example.test' } });
    const before = listReads;
    fireEvent.click(screen.getByTestId('invitation-submit'));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByTestId('invitation-form')).toBeNull());
    await waitFor(() => expect(listReads).toBeGreaterThan(before));
  });
});
