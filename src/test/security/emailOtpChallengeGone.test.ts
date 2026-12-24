/**
 * A resend that names a code which was replaced or used is answered 409
 * `not_found`, so the screen asks for a new one; it is no failure of the
 * server.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import http from 'node:http';

let resendError = '';
vi.mock('../../../server/services/auth/identity.js', () => ({
  findIdentityByEmail: vi.fn(), findIdentityById: vi.fn(async () => ({ email: 'owner@example.test', emailVerifiedAt: null })),
}));
vi.mock('../../../server/services/auth-email.js', () => ({ issueRecoveryEmail: vi.fn(), issueVerificationEmail: vi.fn() }));
vi.mock('../../../server/middleware/security.js', async (original) => ({
  ...(await original<Record<string, unknown>>()), logSecurityEvent: vi.fn(),
}));
vi.mock('../../../server/lib/workspaceAuth.js', async (original) => ({
  ...(await original<Record<string, unknown>>()), requireUser: vi.fn(async () => 'user-1'),
}));
vi.mock('../../../server/services/verification/service.js', async (original) => {
  const real = await original<typeof import('../../../server/services/verification/service.js')>();
  const { VerificationScopeMismatchError } = await import('../../../server/services/verification/types.js');
  return {
    ...real,
    resendVerificationChallenge: vi.fn(async () => {
      if (resendError === 'VERIFICATION_SCOPE_MISMATCH') throw new VerificationScopeMismatchError(resendError);
      if (resendError === 'VERIFICATION_RATE_LIMITED') throw new real.VerificationRateLimitedError();
      throw new Error(resendError);
    }),
  };
});
vi.mock('../../../server/services/verification/crypto.js', async (original) => ({
  ...(await original<Record<string, unknown>>()), hasVerificationPepper: () => true,
}));

const { authEmailRouter } = await import('../../../server/routes/auth-email.js');
const app = express();
app.use((req, _res, next) => { (req as unknown as { serverConfig: object }).serverConfig = {}; next(); });
app.use(express.json());
app.use('/api/auth-email', authEmailRouter);
const server = http.createServer(app).listen(0);
afterAll(() => { server.close(); });

async function resend(code: string) {
  resendError = code;
  const { port } = server.address() as { port: number };
  const res = await fetch(`http://127.0.0.1:${port}/api/auth-email/otp/resend`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ handle: 'h1' }),
  });
  return { status: res.status, body: await res.json() };
}

describe('POST /api/auth-email/otp/resend', () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  beforeEach(() => log.mockClear());

  it('says a replaced code is gone, and logs no failure', async () => {
    expect(await resend('VERIFICATION_SCOPE_MISMATCH')).toEqual({ status: 409, body: { error: 'not_found' } });
    expect(log).not.toHaveBeenCalled();
  });

  it('keeps its other answers', async () => {
    expect(await resend('VERIFICATION_RATE_LIMITED')).toEqual({ status: 429, body: { error: 'too_many_requests' } });
    expect(await resend('connection lost')).toEqual({ status: 500, body: { error: 'internal_error' } });
  });
});
