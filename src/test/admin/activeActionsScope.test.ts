// @vitest-environment node
/**
 * Super Admin's two lists of active actions. The platform's list says how the
 * platform is, so an action for one workspace is not in it; the enforcement
 * list has both, the platform's first. However many workspaces have actions of
 * their own, the platform's stay in sight.
 */
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { makeFakeSupabase, type FakeTables } from '../seo/testUtils/fakeSupabase';

const at = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
const action = (id: string, startedMinutesAgo: number, details: Record<string, unknown>) => ({
  id, action_slug: 'a', action_type: 'mark_system_degraded', trigger_rule_slug: null, trigger_severity: 'critical',
  state: 'active', started_at: at(-startedMinutesAgo), expires_at: at(10), details,
});
const tables: FakeTables = {
  auto_action_events: [
    action('alert', 9, { mapping: 'any_critical' }),
    action('rule', 8, { scope_type: 'platform', scope_key: 'platform' }),
    ...Array.from({ length: 300 }, (_, n) => action(`w${n}`, 1, { scope_type: 'workspace', scope_key: `ws-${n}` })),
  ],
};
vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => makeFakeSupabase(tables) }));

const { adminAutoActionsRouter } = await import('../../../server/routes/adminAutoActions.js');
const { adminEnforcementRouter } = await import('../../../server/routes/adminEnforcement.js');
let server: http.Server;

beforeAll(async () => {
  const app = express();
  app.use((req, _res, next) => { Object.assign(req, { serverConfig: {} }); next(); });
  app.use('/auto-actions', adminAutoActionsRouter);
  app.use('/enforcement', adminEnforcementRouter);
  server = app.listen(0, '127.0.0.1');
  await new Promise((ready) => server.once('listening', ready));
});
afterAll(() => new Promise((done) => { server.close(done); }));

const active = async (path: string): Promise<string[]> => {
  const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/${path}/active`);
  return (await res.json()).active.map((a: { id: string }) => a.id);
};

it('the platform\'s actions are never crowded out by those of workspaces', async () => {
  expect(await active('auto-actions')).toEqual(['rule', 'alert']);
  const both = await active('enforcement');
  expect(both.slice(0, 2)).toEqual(['rule', 'alert']);
  expect(both).toHaveLength(200);
});
