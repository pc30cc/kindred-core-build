// @vitest-environment node
/**
 * Opening an invitation link: 404 is the final "this invitation is not valid"
 * and says nothing about why. A database read that failed is not that answer
 * (500), so the page can offer to try again.
 */
import { afterAll, describe, expect, it, vi } from 'vitest';
import type { AddressInfo } from 'node:net';
import express from 'express';

const state = vi.hoisted(() => ({ message: '' }));
vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => ({ rpc: async () => ({ data: null, error: { message: state.message } }) }),
}));
vi.mock('../../../server/services/auth/sessions.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/auth/sessions.js')>()),
  verifyOriginForMutation: () => true,
}));

const { workspaceInvitationsRouter } = await import('../../../server/routes/workspaceInvitations.js');
const app = express();
app.use((req, _res, next) => { Object.assign(req, { serverConfig: { corsOrigins: [] } }); next(); });
app.use(express.json());
app.use(workspaceInvitationsRouter);
const server = app.listen(0);
afterAll(() => { server.close(); });

const preview = () => fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/preview`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ token: 'x'.repeat(43), purpose: 'manual_handoff' }),
});

describe('POST /preview', () => {
  it('answers 404 for an invitation that is not valid', async () => {
    state.message = 'INVITATION_NOT_FOUND';
    expect((await preview()).status).toBe(404);
  });

  it('answers 500 when the invitation could not be read', async () => {
    state.message = 'canceling statement due to statement timeout';
    const res = await preview();
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'INTERNAL_ERROR' });
  });
});
