// @vitest-environment node
/** The workspace's list of privacy requests says who asked, by name. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createFakeServiceDb, fakeServiceClient, type FakeServiceDb } from '../conversations/fakeServiceDb';

const state = vi.hoisted(() => ({ db: null as unknown as FakeServiceDb }));
vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeServiceClient(state.db) }));
vi.mock('../../../server/lib/workspaceAuth.js', () => ({
  requireUser: async () => 'sara',
  authorizeWorkspaceAccessFor: async () => ({ userId: 'sara', role: 'owner', isAdmin: false }),
}));

const { privacyRouter } = await import('../../../server/routes/privacy.js');
const app = express().use('/api/privacy', privacyRouter);
const WS = '00000000-0000-4000-8000-000000000001';

beforeEach(() => {
  state.db = createFakeServiceDb();
  const job = (id: string, actor_user_id: string) => ({ id, workspace_id: WS, actor_user_id, subject_type: 'contact', download_token_hash: 'h', requested_at: '2026-10-18T08:00:00Z' });
  state.db.tables.privacy_jobs = [job('j1', 'sara'), job('j2', 'ali'), job('j3', 'gone')];
  state.db.tables.profiles = [
    { id: 'sara', full_name: 'Sara Rad', email: 'sara@x.test' },
    { id: 'ali', full_name: null, email: 'ali@x.test' },
  ];
});

describe('GET /api/privacy/jobs of a workspace', () => {
  it('has the name, else the address, of who asked, and nothing for an account that is gone', async () => {
    const res = await request(app).get(`/api/privacy/jobs?workspace_id=${WS}`);
    expect(res.status).toBe(200);
    const names = Object.fromEntries((res.body.jobs as Array<{ id: string; actor_name: string | null }>).map((j) => [j.id, j.actor_name]));
    expect(names).toEqual({ j1: 'Sara Rad', j2: 'ali@x.test', j3: null });
    expect(JSON.stringify(res.body)).not.toContain('download_token_hash');
  });
});
