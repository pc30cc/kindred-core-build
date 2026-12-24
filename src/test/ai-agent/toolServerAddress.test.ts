// @vitest-environment node
/**
 * The addresses of the assistant's tool servers and webhook tools
 * (server/routes/ai-agent/automation.ts): only https on a public host is
 * saved, and a server's test reads the address by the same rule. A ready
 * tool is added once by its name.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';

const db = vi.hoisted(() => ({ writes: [] as Array<Record<string, unknown>>, row: {} as Record<string, unknown>, held: [] as Array<Record<string, unknown>> }));
vi.mock('node:dns/promises', async (original) => {
  const lookup = async (host: string) => [{ address: host === 'inside.example.com' ? '10.0.0.8' : '93.184.215.14', family: 4 }];
  return { ...(await original<typeof import('node:dns/promises')>()), lookup, default: { lookup } };
});
vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => ({
    from: () => {
      const q: Record<string, unknown> = {
        select: () => q,
        eq: () => q,
        limit: async () => ({ data: db.held, error: null }),
        insert: (r: Record<string, unknown>) => { db.writes.push(r); return q; },
        update: (r: Record<string, unknown>) => { db.writes.push(r); return q; },
        maybeSingle: async () => ({ data: db.row, error: null }),
        single: async () => ({ data: { id: 's-1' }, error: null }),
        then: (ok: (v: unknown) => unknown) => ok({ data: null, error: null }),
      };
      return q;
    },
  }),
}));
vi.mock('../../../server/lib/workspaceAuth.js', async (original) => ({
  ...(await original<typeof import('../../../server/lib/workspaceAuth.js')>()),
  authorizeWorkspaceAccess: async () => ({ userId: 'u-1', role: 'owner', isAdmin: false }),
}));

const { automationRouter } = await import('../../../server/routes/ai-agent/automation.js');
const app = express();
app.use(express.json());
app.use('/ai', automationRouter);

const WS = '11111111-1111-4111-8111-111111111111';
const REFUSED = ['not-a-url', 'http://127.0.0.1:5432/', 'https://169.254.169.254/latest', 'http://mcp.example.com', 'https://localhost', 'https://inside.example.com'];
const PUBLIC = 'https://mcp.example.com/sse';

beforeEach(() => {
  db.writes = [];
  db.held = [];
  db.row = { id: 's-1', workspace_id: WS, name: 'mine', server_type: 'mcp', auth_type: 'none', risk_level: 'low' };
});

describe("a tool's address", () => {
  it.each(REFUSED)('%s is not saved', async (address) => {
    const answers = [
      await request(app).post('/ai/tool-servers').send({ workspaceId: WS, name: 'mine', endpoint_url: address }),
      await request(app).patch('/ai/tool-servers/s-1').send({ endpoint_url: address }),
      await request(app).post('/ai/tools').send({ workspaceId: WS, name: 'notify', tool_type: 'webhook', config_json: { url: address } }),
      await request(app).patch('/ai/tools/s-1').send({ config_json: { url: address } }),
    ];
    for (const r of answers) expect([r.status, r.body.error]).toEqual([400, 'address_not_public']);
    expect(db.writes).toEqual([]);
  });

  it('a public https address is saved, and so is a change that names none', async () => {
    expect((await request(app).post('/ai/tool-servers').send({ workspaceId: WS, name: 'mine', endpoint_url: PUBLIC })).status).toBe(201);
    expect((await request(app).post('/ai/tools').send({ workspaceId: WS, name: 'notify', tool_type: 'webhook', config_json: { url: PUBLIC } })).status).toBe(201);
    expect((await request(app).patch('/ai/tool-servers/s-1').send({ name: 'renamed' })).status).toBe(200);
    expect((await request(app).patch('/ai/tools/s-1').send({ enabled: true })).status).toBe(200);
    expect(db.writes).toHaveLength(4);
  });

  it("a server's test reads a stored address by the same rule", async () => {
    const check = async (endpoint_url: string) => {
      db.row = { ...db.row, endpoint_url };
      return (await request(app).post('/ai/tool-servers/s-1/test').send({})).body.ok;
    };
    for (const address of REFUSED) expect([address, await check(address)]).toEqual([address, false]);
    expect(await check(PUBLIC)).toBe(true);
  });
});

describe('a ready tool', () => {
  const add = (tool_type: string) => request(app).post('/ai/tools').send({ workspaceId: WS, name: 'get_order', tool_type });

  it('that is there already is the answer, and no second one is made', async () => {
    db.held = [{ id: 't-9', name: 'get_order' }];
    const again = await add('internal');
    expect([again.status, again.body]).toEqual([200, { item: { id: 't-9', name: 'get_order' }, existed: true }]);
    expect(db.writes).toEqual([]);
  });

  it('is made when it is not there', async () => {
    expect((await add('internal')).status).toBe(201);
    expect(db.writes).toHaveLength(1);
  });
});
