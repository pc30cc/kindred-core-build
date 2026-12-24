// @vitest-environment node
/**
 * "Delete my account" on the privacy page (POST /api/privacy/jobs, subject
 * `user`) is taken from somebody who owns no workspace, by the rule of the
 * deletion itself: an owner hands it over first, whatever billing account row
 * they have, and an answer that cannot be read takes no job.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import express from 'express';
import request from 'supertest';

const db = vi.hoisted(() => ({ rows: {} as Record<string, unknown[]>, down: '', jobs: 0, me: '' }));
vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => ({
    from: (table: string) => {
      const answer = () => (db.down === table ? { data: null, error: { message: 'down' } } : { data: db.rows[table] ?? [], error: null });
      const b: Record<string, unknown> = {
        select: () => b, eq: () => b, in: () => b, is: () => b, order: () => b, limit: () => b,
        insert: () => { db.jobs += 1; return b; },
        single: async () => ({ data: { id: 'job-1' }, error: null }),
        maybeSingle: async () => ({ data: null, error: null }),
        then: (resolve: (v: unknown) => unknown) => resolve(answer()),
      };
      return b;
    },
  }),
}));
vi.mock('../../../server/lib/workspaceAuth.js', () => ({ requireUser: async () => db.me, authorizeWorkspaceAccessFor: async () => null }));
vi.mock('../../../server/services/auth/identity.js', () => ({ findIdentityById: async () => ({ id: db.me, email: null }) }));
vi.mock('../../../server/services/privacy/audit.js', () => ({ writePrivacyAudit: async () => undefined }));
vi.mock('../../../server/services/privacy/reauth.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), consumeReauthToken: () => true }));
vi.mock('../../../server/services/privacy/identity.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  resolveSubject: async () => ({ contact_ids: [], visitor_ids: [], emails: [], conversation_ids: [], user_ids: [] }),
}));
vi.mock('../../../server/services/storage/index.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), isUserWritable: async () => true }));

const { privacyRouter } = await import('../../../server/routes/privacy.js');
const app = express().use(express.json()).use('/api/privacy', privacyRouter);
const askDeletion = () => request(app).post('/api/privacy/jobs')
  .send({ action: 'delete', subject_type: 'user', subject_id: db.me, reauth_token: 'x'.repeat(40) });

// Another person each time: a person may ask twice an hour.
beforeEach(() => { Object.assign(db, { rows: {}, down: '', jobs: 0, me: randomUUID() }); });

describe('a person asks for their own account to be deleted', () => {
  it('an owner of a workspace hands it over first', async () => {
    db.rows.workspaces = [{ id: 'ws-1' }];
    const res = await askDeletion();
    expect([res.status, res.body.code, db.jobs]).toEqual([409, 'OWNS_ACCOUNT', 0]);
  });
  it('a billing account row alone keeps nobody', async () => {
    db.rows.accounts = [{ id: 'acc-1' }];
    const res = await askDeletion();
    expect([res.status, db.jobs]).toEqual([201, 1]);
  });
  it('no job while the workspaces cannot be read', async () => {
    db.down = 'workspaces';
    expect([(await askDeletion()).status, db.jobs]).toEqual([500, 0]);
  });
});
