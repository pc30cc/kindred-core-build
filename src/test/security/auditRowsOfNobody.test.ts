// @vitest-environment node
/**
 * The audit log takes what belongs to no workspace (a platform setting, a
 * person's own privacy job) and what no person did (a shop that disconnects
 * itself): such a row says null, never an id that exists nowhere, and a row
 * the database refuses is logged with the action it lost, never thrown.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';

const state = vi.hoisted(() => ({
  rows: [] as Array<Record<string, unknown>>,
  refusal: null as null | { message: string },
}));
vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => ({
    from: (table: string) => ({
      insert: async (row: Record<string, unknown>) => {
        if (table === 'audit_logs') state.rows.push(row);
        return { error: state.refusal };
      },
    }),
    rpc: async () => ({ data: true, error: null }),
  }),
}));
vi.mock('../../../server/services/geo/settings.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  patchMapGeoSettings: async () => ({ maxmind_update: {} }),
}));
vi.mock('../../../server/services/auth/sessions.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/auth/sessions.js')>()),
  validateSessionToken: async () => ({ sessionId: 's', userId: 'admin-1', email: 'admin@test.local' }),
}));

const { mapGeoRouter } = await import('../../../server/routes/mapGeo.js');
const { writePrivacyAudit } = await import('../../../server/services/privacy/audit.js');
const { writeCommerceAudit, recordCommerceToolAudit } = await import('../../../server/services/commerce/audit.js');
const config = { supabaseUrl: 'http://x', supabaseServiceRoleKey: 'k', corsOrigins: [] } as never;

let warned: string[];
beforeEach(() => {
  state.rows = [];
  state.refusal = null;
  warned = [];
  vi.spyOn(console, 'warn').mockImplementation((...args: unknown[]) => { warned.push(args.join(' ')); });
});
afterEach(() => vi.restoreAllMocks());

const disconnect = () => writeCommerceAudit(config, {
  workspaceId: 'ws-1', userId: null, action: 'commerce.connection.disconnected', entityType: 'commerce_connection', entityId: 'c-1',
});

describe('audit rows that name no workspace or no person', () => {
  it('a map setting is the platform\'s', async () => {
    const app = express();
    app.use((req, _res, next) => { Object.assign(req, { serverConfig: config, adminUser: { id: 'admin-1' } }); next(); });
    app.use(express.json());
    app.use('/map', mapGeoRouter);
    const res = await request(app).put('/map/settings').set('authorization', 'Bearer t').send({ display: { fill_viewport: true } });
    expect(res.status).toBe(200);
    expect(state.rows).toMatchObject([{ action: 'map_geo.settings.update', user_id: 'admin-1', workspace_id: null }]);
  });

  it('a person\'s own privacy job is no workspace\'s, and is written', async () => {
    await writePrivacyAudit(config, { workspaceId: null, userId: 'u-1', action: 'privacy.delete.completed', jobId: 'j-1' });
    expect(state.rows).toMatchObject([{ action: 'privacy.delete.completed', user_id: 'u-1', workspace_id: null, entity_id: 'j-1' }]);
  });

  it('a shop that disconnects itself is nobody\'s act', async () => {
    await disconnect();
    expect(state.rows).toMatchObject([{ action: 'commerce.connection.disconnected', user_id: null, workspace_id: 'ws-1' }]);
    expect(warned).toEqual([]);
  });

  it('a row the database refuses is logged, not thrown', async () => {
    state.refusal = { message: 'null value in column' };
    await disconnect();
    await recordCommerceToolAudit(config, { workspaceId: 'ws-1', connectionId: null, toolName: 'search', durationMs: 1, success: true });
    expect(warned).toEqual([
      '[audit_logs] commerce.connection.disconnected was not recorded: null value in column',
      '[commerce.audit] tool audit write failed: null value in column',
    ]);
  });
});
