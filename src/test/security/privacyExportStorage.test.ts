// @vitest-environment node
/**
 * A data export (a person's own, or a contact's) is asked for only while
 * there is somewhere to put the file: with no storage set, the request is
 * answered at once, with its own code, and leaves no job, no spent password
 * step and no spent allowance. A setting that could not be read is not a
 * "no". A deletion needs no storage.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import express from 'express';
import request from 'supertest';

const db = vi.hoisted(() => ({ rows: {} as Record<string, unknown>, down: '', jobs: 0, proofs: 0, me: '', ws: '' }));
vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => ({
    from: (table: string) => {
      const one = () => (db.down === table ? { data: null, error: { message: 'down' } } : { data: db.rows[table] ?? null, error: null });
      const b: Record<string, unknown> = {
        select: () => b, eq: () => b, in: () => b, is: () => b, order: () => b, limit: () => b,
        insert: () => { db.jobs += 1; return b; },
        single: async () => ({ data: { id: 'job-1' }, error: null }),
        maybeSingle: async () => one(),
        then: (resolve: (v: unknown) => unknown) => resolve({ data: [], error: null }),
      };
      return b;
    },
  }),
}));
vi.mock('../../../server/lib/workspaceAuth.js', () => ({
  requireUser: async () => db.me,
  authorizeWorkspaceAccessFor: async () => ({ userId: db.me, role: 'owner', isAdmin: false }),
}));
vi.mock('../../../server/services/auth/identity.js', () => ({ findIdentityById: async () => ({ id: db.me, email: null }) }));
vi.mock('../../../server/services/privacy/audit.js', () => ({ writePrivacyAudit: async () => undefined }));
vi.mock('../../../server/services/privacy/reauth.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), consumeReauthToken: () => { db.proofs += 1; return true; } }));
vi.mock('../../../server/services/privacy/identity.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  resolveSubject: async () => ({ contact_ids: [], visitor_ids: [], emails: [], conversation_ids: [], user_ids: [] }),
}));
vi.mock('../../../server/services/storage/index.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), isUserWritable: async () => true, isWorkspaceWritable: async () => true }));

const { privacyRouter } = await import('../../../server/routes/privacy.js');
const app = express().use(express.json()).use('/api/privacy', privacyRouter);
const post = (body: Record<string, unknown>) => request(app).post('/api/privacy/jobs').send(body);
const own = (action = 'export') => post({ action, subject_type: 'user', subject_id: db.me, reauth_token: 'x'.repeat(40) });
const contact = () => post({ action: 'export', subject_type: 'contact', subject_id: 'c-1', workspace_id: db.ws });

// Another person and workspace each time: both have an hourly allowance.
beforeEach(() => { Object.assign(db, { rows: {}, down: '', jobs: 0, proofs: 0, me: randomUUID(), ws: randomUUID() }); });

const PLATFORM = { value: { provider: 'bunny_storage', config: { storage_zone: 'z', api_key: 'k' } } };

describe('no storage is set for exports', () => {
  it('a person’s own export and a contact’s are refused at once, nothing is spent', async () => {
    for (const ask of [own, contact]) {
      const res = await ask();
      expect([res.status, res.body.code]).toEqual([409, 'EXPORT_UNAVAILABLE']);
    }
    expect([db.jobs, db.proofs]).toEqual([0, 0]);
  });

  it('six asks leave the hourly allowance whole', async () => {
    for (let i = 0; i < 6; i += 1) await contact();
    db.rows.app_runtime_config = PLATFORM;
    expect((await contact()).status).toBe(201);
  });

  it('a deletion is taken as before', async () => {
    expect([(await own('delete')).status, db.jobs]).toEqual([201, 1]);
  });
});

describe('a storage is set, or not known', () => {
  it('the platform’s: both are taken', async () => {
    db.rows.app_runtime_config = PLATFORM;
    expect([(await own()).status, (await contact()).status, db.jobs]).toEqual([201, 201, 2]);
  });

  it('the setting could not be read: not a refusal', async () => {
    db.down = 'app_runtime_config';
    expect([(await own()).status, db.jobs]).toEqual([201, 1]);
  });
});
