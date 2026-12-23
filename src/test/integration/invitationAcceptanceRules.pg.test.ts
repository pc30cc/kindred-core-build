/**
 * The rules an invitation is accepted by, on the real migration chain, the
 * real routes and the real worker:
 *   - a wrong one-time code counts, and the code runs out (migration 318);
 *   - a repeated acceptance opens a session only for an account that could sign
 *     in now, and only while its ledger row lives (a day).
 */
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import crypto from 'node:crypto';

const DSN = process.env.TEST_DATABASE_URL || process.env.CLEAN_INSTALL_DATABASE_URL;
if (!DSN && process.env.REQUIRE_WI_DB === '1') {
  throw new Error(
    'REQUIRE_WI_DB=1 but neither TEST_DATABASE_URL nor CLEAN_INSTALL_DATABASE_URL is set — ' +
      'the workspace-invitation PostgreSQL suites are mandatory and must not be skipped.',
  );
}
const suite = DSN ? describe : describe.skip;

vi.mock('../../../server/middleware/security.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../server/middleware/security.js')>();
  const passthrough = (_req: unknown, _res: unknown, next: () => void) => next();
  return { ...actual, authRateLimiter: passthrough };
});

vi.mock('../../../server/services/email/index.js', async () => {
  const { captureEmail } = await import('./invitationHarness.js');
  return { sendEmail: async (_config: unknown, req: unknown) => captureEmail(req) };
});

vi.mock('../../../server/supabase.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../server/supabase.js')>();
  const { makePgServiceClient, harnessState } = await import('./invitationHarness.js');
  return { ...actual, getServiceClient: () => makePgServiceClient(() => harnessState.db) };
});

const { startHarness } = await import('./invitationHarness.js');
type H = Awaited<ReturnType<typeof startHarness>>;
let h: H;

const API = '/api/workspace-invitations';

/** An invitation made by a fresh owner, and the token of its manual link. */
async function invite(name: string, over: Record<string, unknown> = {}) {
  const owner = await h.makeOwner(`${name}.owner.${Date.now()}@example.test`);
  const payload = h.invitePayload(owner.workspaceId, over);
  const created = await h.call('POST', API, { cookie: owner.cookie, body: payload });
  expect(created.status, JSON.stringify(created.json)).toBe(201);
  return {
    owner,
    email: String(payload.email),
    invitationId: String(created.json.invitation.id),
    token: h.tokenFromManualLink(created.json.manualLink),
  };
}

async function sendCode(token: string, email: string): Promise<string> {
  const asked = await h.call('POST', `${API}/otp/request`, {
    addr: h.freshAddr(), body: { requestId: h.rid(), token, purpose: 'manual_handoff' },
  });
  expect(asked.status, JSON.stringify(asked.json)).toBe(200);
  return h.otpCodeFor(email);
}

/** `n` six-digit codes that are not `right`. */
function wrongCodes(right: string, n: number): string[] {
  return Array.from({ length: n + 1 }, (_, i) => String(100_000 + i)).filter((c) => c !== right).slice(0, n);
}

const verifyCode = (token: string, code: string) => h.call('POST', `${API}/otp/verify`, {
  addr: h.freshAddr(), body: { requestId: h.rid(), token, purpose: 'manual_handoff', code },
});

const otpRow = (invitationId: string) => h.one(
  `SELECT attempts, max_attempts, revoked_at, consumed_at FROM public.workspace_invitation_otps
    WHERE invitation_id = $1 ORDER BY created_at DESC LIMIT 1`, [invitationId],
);

const memberCount = (workspaceId: string, email: string) => h.countOf(
  `SELECT count(*)::int AS n FROM public.workspace_members m JOIN public.profiles p ON p.id = m.user_id
    WHERE m.workspace_id = $1 AND lower(p.email) = lower($2)`, [workspaceId, email],
);

/** Accepts a new member through the manual link; the request can be sent again. */
async function acceptNew(name: string) {
  const owner = await h.makeOwner(`${name}.owner.${Date.now()}@example.test`);
  h.freshAddr();
  const inv = await h.prepareAcceptable(owner.cookie, owner.workspaceId);
  const body = inv.acceptBody();
  const again = () => h.call('POST', `${API}/accept-new`, { addr: h.freshAddr(), cookie: inv.proofCookie, body });
  const first = await again();
  expect(first.status, JSON.stringify(first.json)).toBe(200);
  expect(first.json.session).toBe('created');
  return { ...inv, owner, again, userId: String(first.json.user_id) };
}

suite('How an invitation is accepted', () => {
  beforeAll(async () => { h = await startHarness(DSN!); }, 300_000);
  afterAll(async () => { if (h) await h.stop(); }, 300_000);

  it('counts every wrong code, and the code is over after the fifth', async () => {
    const inv = await invite('codes');
    const right = await sendCode(inv.token, inv.email);

    for (const [i, code] of wrongCodes(right, 5).entries()) {
      const res = await verifyCode(inv.token, code);
      expect(res.status).toBe(400);
      expect(res.json.error).toBe('OTP_INVALID');
      expect(res.setCookie.some((c) => c.startsWith('wi_proof='))).toBe(false);
      expect((await otpRow(inv.invitationId))!.attempts).toBe(i + 1);
    }
    expect((await otpRow(inv.invitationId))!.revoked_at).not.toBeNull();

    const late = await verifyCode(inv.token, right);
    expect(late.status).toBe(400);
    expect(late.json.error).toBe('OTP_INVALID');
    expect(await h.countOf(
      'SELECT count(*)::int AS n FROM public.workspace_invitation_proofs WHERE invitation_id = $1', [inv.invitationId],
    )).toBe(0);
    // A refused code is not a result: nothing is kept to be replayed.
    expect(await h.countOf(
      `SELECT count(*)::int AS n FROM public.workspace_invitation_idempotency
        WHERE operation = 'otp_verify' AND invitation_id = $1`, [inv.invitationId],
    )).toBe(0);
  }, 90_000);

  it('still takes the right code after a mistake', async () => {
    const inv = await invite('mistake');
    const right = await sendCode(inv.token, inv.email);
    expect((await verifyCode(inv.token, wrongCodes(right, 1)[0])).status).toBe(400);
    const ok = await verifyCode(inv.token, right);
    expect(ok.status, JSON.stringify(ok.json)).toBe(200);
    expect(h.cookieOf(ok, 'wi_proof')).toBeTruthy();
    expect((await otpRow(inv.invitationId))!.consumed_at).not.toBeNull();
  }, 90_000);

  it('raises the refusal for a server that does not read it from the answer', async () => {
    const inv = await invite('older');
    await sendCode(inv.token, inv.email);
    const args = {
      token_hash: crypto.createHash('sha256').update(inv.token).digest('hex'),
      code_digest: 'v1:not-the-code',
      proof_hash: crypto.randomBytes(32).toString('hex'),
      proof_expires_at: new Date(Date.now() + 60_000).toISOString(),
    };
    const execute = (extra: Record<string, unknown>) => h.db.query(
      `SELECT public.wi_execute_idempotent($1, $2, 'otp_verify', 'public', NULL, $3, NULL, $4) AS r`,
      [crypto.randomBytes(16).toString('hex'), 'f'.repeat(64), inv.invitationId, JSON.stringify({ ...args, ...extra })],
    );
    await expect(execute({})).rejects.toThrow('OTP_INVALID');
    const answered = await execute({ refusal_as_answer: true });
    expect(answered.rows[0].r).toEqual({ replayed: false, refused: 'OTP_INVALID' });
  }, 90_000);

  it('opens a new session when the same acceptance is sent again', async () => {
    const accepted = await acceptNew('again');
    const replay = await accepted.again();
    expect(replay.status).toBe(200);
    expect(replay.json).toMatchObject({ replayed: true, session: 'created' });
    expect(h.cookieOf(replay, 'gs_session')).toBeTruthy();
  }, 90_000);

  it('opens no session for a disabled account, however often it is sent', async () => {
    const accepted = await acceptNew('disabled');
    await h.db.query(`UPDATE public.user_credentials SET status = 'disabled' WHERE user_id = $1`, [accepted.userId]);
    const replay = await accepted.again();
    expect(replay.status).toBe(403);
    expect(replay.json.error).toBe('ACCOUNT_DISABLED');
    expect(h.cookieOf(replay, 'gs_session')).toBeNull();
  }, 90_000);

  it('opens no session with a password that is no longer the account\'s', async () => {
    const accepted = await acceptNew('password');
    const { hashPassword } = await import('../../../server/services/auth/password.js');
    await h.db.query('UPDATE public.user_credentials SET password_hash = $1 WHERE user_id = $2',
      [await hashPassword('AnotherHorseBattery2'), accepted.userId]);
    const replay = await accepted.again();
    expect(replay.status).toBe(200);
    expect(replay.json.session).toBe('SESSION_CREATE_FAILED_LOGIN_REQUIRED');
    expect(h.cookieOf(replay, 'gs_session')).toBeNull();
  }, 90_000);

  it('replays an acceptance only until its ledger row expires, and the worker removes the row', async () => {
    const accepted = await acceptNew('ledger');
    const expire = `UPDATE public.workspace_invitation_idempotency SET expires_at = now() - interval '1 minute'
                     WHERE operation = 'accept_new' AND invitation_id = $1`;
    await h.db.query(expire, [accepted.invitationId]);

    const late = await accepted.again();
    expect(late.status).toBe(404);
    expect(late.json.error).toBe('INVITATION_NOT_FOUND');
    expect(h.cookieOf(late, 'gs_session')).toBeNull();

    const { drainInvitationJobs } = await import('../../../server/services/invitations/worker.js');
    await drainInvitationJobs(h.workerConfig);
    expect(await h.countOf(
      `SELECT count(*)::int AS n FROM public.workspace_invitation_idempotency WHERE expires_at <= now()`,
    )).toBe(0);
    expect(await memberCount(accepted.owner.workspaceId, accepted.email)).toBe(1);
  }, 90_000);
});
