// @vitest-environment node
/**
 * GET /api/knowledge-base/permissions says what the Knowledge Base's writes
 * would answer this person: the granular permissions for articles, owner and
 * admin for the Q&A and the files, everything for a platform admin. A check
 * that could not be made is a 503, never a "no".
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';

const WS = '11111111-1111-4111-8111-111111111111';
const h = vi.hoisted(() => ({ auth: null as unknown, granted: [] as string[], error: null as null | { message: string } }));
vi.mock('../../../server/lib/workspaceAuth.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/lib/workspaceAuth.js')>()),
  authorizeWorkspaceAccess: async (_req: unknown, res: { status(n: number): { json(b: unknown): void } }) => {
    if (!h.auth) res.status(403).json({ error: 'Not a workspace member' });
    return h.auth;
  },
}));
vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => ({
    rpc: async (_fn: string, a: { _permission_key: string }) => ({ data: h.error ? null : h.granted.includes(a._permission_key), error: h.error }),
  }),
}));
const { knowledgeBaseRouter } = await import('../../../server/routes/knowledgeBase.js');
const app = express();
app.use('/kb', knowledgeBaseRouter);
const ask = async () => { const r = await request(app).get(`/kb/permissions?workspaceId=${WS}`); return [r.status, r.body]; };

beforeEach(() => { h.granted = []; h.error = null; });

describe('what the caller may do in the Knowledge Base', () => {
  it.each([
    ['an agent', { userId: 'u', isAdmin: false, role: 'agent' }, [], { manage: false, publish: false, sources: false }],
    ['an agent given the articles', { userId: 'u', isAdmin: false, role: 'agent' }, ['can_manage_knowledge_base'], { manage: true, publish: false, sources: false }],
    ['the owner', { userId: 'u', isAdmin: false, role: 'owner' }, ['can_manage_knowledge_base', 'can_publish_knowledge_base'], { manage: true, publish: true, sources: true }],
    ['a platform admin', { userId: 'u', isAdmin: true, role: null }, [], { manage: true, publish: true, sources: true }],
  ])('%s', async (_name, auth, granted, answer) => {
    h.auth = auth;
    h.granted = granted;
    expect(await ask()).toEqual([200, answer]);
  });

  it('not a member: refused; not readable: 503', async () => {
    h.auth = null;
    expect((await ask())[0]).toBe(403);
    h.auth = { userId: 'u', isAdmin: false, role: 'agent' };
    h.error = { message: 'down' };
    expect((await ask())[0]).toBe(503);
  });
});
