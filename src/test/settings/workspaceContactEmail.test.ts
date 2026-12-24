// @vitest-environment node
/**
 * PATCH /api/workspaces/:id/branding: the contact email is an address or
 * none. Another value is refused by name and nothing is written; every other
 * field saves as before.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';

const written = vi.hoisted(() => [] as Array<Record<string, unknown>>);
vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => ({
    from: () => ({
      update: (patch: Record<string, unknown>) => {
        written.push(patch);
        return { eq: () => ({ select: () => ({ single: async () => ({ data: patch, error: null }) }) }) };
      },
    }),
  }),
}));
vi.mock('../../../server/lib/workspaceAuth.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/lib/workspaceAuth.js')>()),
  authorizeWorkspaceAccess: async () => ({ userId: 'u-1', isAdmin: false, role: 'owner' }),
}));
vi.mock('../../../server/lib/cacheBus.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/lib/cacheBus.js')>()),
  publishCacheInvalidation: () => undefined,
}));
vi.mock('../../../server/services/storage/urlResolver.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  createStorageUrlResolver: () => ({ workspace: async () => null }),
}));

const { workspacesRouter } = await import('../../../server/routes/workspaces.js');
const app = express();
app.use((req, _res, next) => { (req as unknown as { serverConfig: object }).serverConfig = {}; next(); });
app.use(express.json());
app.use('/api/workspaces', workspacesRouter);
const save = (body: object) => request(app).patch('/api/workspaces/00000000-0000-4000-8000-0000000000c1/branding').send(body);

beforeEach(() => { written.length = 0; });

describe('the workspace\'s contact email', () => {
  it.each(['team at shop', 'team@', '@shop.test', 'a@b', 7])('%s is refused, and nothing is written', async (value) => {
    const res = await save({ support_email: value });
    expect(res.status).toBe(400);
    expect(res.body.details).toHaveProperty('support_email');
    expect(written).toEqual([]);
  });

  it('an address is saved, without the spaces around it', async () => {
    expect((await save({ support_email: ' help@shop.test ' })).status).toBe(200);
    expect(written[0]).toMatchObject({ support_email: 'help@shop.test' });
  });

  it.each([null, '', '  '])('%j empties it', async (value) => {
    expect((await save({ support_email: value })).status).toBe(200);
    expect(written[0]).toMatchObject({ support_email: null });
  });

  it('the other fields save without it', async () => {
    expect((await save({ contact_info: { phone: '+1 555 0100 ext 12' } })).status).toBe(200);
    expect(written[0]).toMatchObject({ contact_info: { phone: '+1 555 0100 ext 12' } });
    expect(written[0]).not.toHaveProperty('support_email');
  });
});
