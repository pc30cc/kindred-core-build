// @vitest-environment node
/**
 * Super Admin's log filters, as the database receives them:
 *   - the audit log's range includes the whole last day (its end is exclusive);
 *   - an e-mail address is looked up as it is written: `_` and `%` in it are
 *     characters, not wildcards.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { ilikeExact } from '../../../server/utils/ilike.js';
import { opSql } from '../../../server/db/postgrest/plan.js';

type Filter = [table: string, op: string, column: string, value: unknown];
const seen = vi.hoisted(() => ({ filters: [] as Filter[] }));

vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => ({
    from(table: string) {
      const builder: Record<string, unknown> = {};
      for (const op of ['select', 'order', 'limit', 'range', 'in', 'or']) builder[op] = () => builder;
      for (const op of ['eq', 'gte', 'lt', 'lte', 'ilike']) {
        builder[op] = (column: string, value: unknown) => { seen.filters.push([table, op, column, value]); return builder; };
      }
      builder.maybeSingle = async () => ({ data: table === 'profiles' ? { email: 'first_last@example.com' } : null, error: null });
      builder.then = (resolve: (v: unknown) => void) => resolve({ data: [], error: null, count: 0 });
      return builder;
    },
  }),
}));
vi.mock('../../../server/lib/workspaceAuth.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/lib/workspaceAuth.js')>()),
  requirePlatformAdmin: async () => 'admin-1',
}));

const { adminManagementRouter } = await import('../../../server/routes/adminManagement.js');
const { adminRouter } = await import('../../../server/routes/admin.js');
const app = express();
app.use((req, _res, next) => {
  Object.assign(req, { serverConfig: {} });
  next();
});
app.use('/management', adminManagementRouter);
app.use('/admin', adminRouter);

const filtersOf = (table: string) => seen.filters.filter((f) => f[0] === table).map(([, op, column, value]) => [op, column, value]);

beforeEach(() => { seen.filters = []; });

describe('audit log range', () => {
  it('an instant is the exclusive end', async () => {
    await request(app).get('/management/audit-logs?from=2026-12-01T20:30:00.000Z&to=2026-12-03T20:30:00.000Z').expect(200);
    expect(filtersOf('audit_logs')).toEqual([
      ['gte', 'created_at', '2026-12-01T20:30:00.000Z'],
      ['lt', 'created_at', '2026-12-03T20:30:00.000Z'],
    ]);
  });

  it('a bare day is that whole day', async () => {
    await request(app).get('/management/audit-logs?from=2026-12-31&to=2026-12-31').expect(200);
    expect(filtersOf('audit_logs')).toEqual([
      ['gte', 'created_at', '2026-12-31T00:00:00.000Z'],
      ['lt', 'created_at', '2027-01-01T00:00:00.000Z'],
    ]);
  });
});

describe('an address in a filter is matched as it is written', () => {
  it('login attempts', async () => {
    await request(app).get('/management/login-attempts?email=first_last%2525@example.com').expect(200);
    expect(filtersOf('login_attempts')).toEqual([['ilike', 'email', 'first\\_last\\%25@example.com']]);
  });

  it("a person's e-mails", async () => {
    await request(app).get('/admin/users/11111111-1111-4111-8111-111111111111/messages').expect(200);
    expect(filtersOf('email_logs')).toEqual([['ilike', 'recipient_email', 'first\\_last@example.com']]);
  });

  it('a star never becomes "anything"', () => {
    const values: unknown[] = [];
    const params = { add: (v: unknown) => { values.push(v); return '$1'; } };
    opSql('email', { operation: { op: 'ilike', value: ilikeExact('a*b\\c@example.com') } } as never, params as never);
    expect(values).toEqual(['a_b\\\\c@example.com']);
  });
});
