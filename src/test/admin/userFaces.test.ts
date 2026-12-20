/**
 * Super Admin → Users shows the photo a user uploaded and the logo of their
 * workspace (server/services/admin/userFaces.ts): the photo is derived from
 * `profiles.avatar_storage_key`, the logo from `workspace_branding` (a pasted
 * URL first, else our key), and a failed lookup never breaks the list.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../../server/services/storage/urlResolver.js', () => {
  const resolver = {
    user: async (id: string, key: string | null) => (key ? `https://cdn.test/${key}` : null),
    workspace: async (id: string, key: string | null) => (key ? `https://cdn.test/ws/${id}/${key}` : null),
    prewarmGlobal: async () => undefined,
    prewarmWorkspaces: async () => undefined,
  };
  return {
    createStorageUrlResolver: () => resolver,
    hydrateUserAvatars: async (_r: unknown, rows: Array<{ id: string; avatar_storage_key?: string | null; avatar_url?: string | null }>) => {
      for (const row of rows) {
        row.avatar_url = row.avatar_storage_key ? `https://cdn.test/${row.avatar_storage_key}` : null;
        delete row.avatar_storage_key;
      }
      return rows;
    },
  };
});

const { attachUserListFaces, attachUserDetailFaces } = await import('../../../server/services/admin/userFaces');

type Row = Record<string, unknown>;
function fakeDb(tables: Record<string, Row[]>, failing: string[] = []) {
  return {
    from(table: string) {
      let rows = [...(tables[table] ?? [])];
      const q = {
        select: () => q,
        in: (col: string, values: unknown[]) => { rows = rows.filter((r) => values.includes(r[col])); return q; },
        order: (col: string) => { rows.sort((a, b) => String(a[col]).localeCompare(String(b[col]))); return q; },
        then: (resolve: (v: unknown) => void) =>
          resolve(failing.includes(table) ? { data: null, error: { message: 'boom' } } : { data: rows, error: null }),
      };
      return q;
    },
  } as never;
}

const config = {} as never;

describe('Super Admin → Users: photos and workspace logos', () => {
  const db = () => fakeDb({
    profiles: [
      { id: 'u1', avatar_storage_key: 'users/u1/avatar/a.webp' },
      { id: 'u2', avatar_storage_key: null },
    ],
    workspaces: [
      { id: 'w-new', owner_id: 'u1', created_at: '2026-11-01' },
      { id: 'w-old', owner_id: 'u1', created_at: '2026-10-01' },
      { id: 'w2', owner_id: 'u2', created_at: '2026-10-05' },
    ],
    workspace_branding: [
      { workspace_id: 'w-old', logo_url: null, logo_storage_key: 'workspaces/w-old/logo.png' },
      { workspace_id: 'w2', logo_url: 'https://pasted.example/logo.png', logo_storage_key: 'ignored' },
    ],
  });

  it('the list carries the uploaded photo and the oldest owned workspace\'s logo', async () => {
    const rows = await attachUserListFaces(config, db(), [
      { id: 'u1', avatar_url: null },
      { id: 'u2', avatar_url: null },
      { id: 'u3', avatar_url: null },
    ]);
    expect(rows[0]).toMatchObject({ avatar_url: 'https://cdn.test/users/u1/avatar/a.webp', workspace_logo_url: 'https://cdn.test/ws/w-old/workspaces/w-old/logo.png' });
    expect(rows[1]).toMatchObject({ avatar_url: null, workspace_logo_url: 'https://pasted.example/logo.png' });
    expect(rows[2]).toMatchObject({ avatar_url: null, workspace_logo_url: null });
    expect(JSON.stringify(rows)).not.toContain('avatar_storage_key');
  });

  it('a user page carries the photo and every workspace\'s logo', async () => {
    const detail: { profile: Row; workspaces: Row[] } = {
      profile: { id: 'u1', avatar_url: null },
      workspaces: [{ id: 'w-old' }, { id: 'w-new' }],
    };
    await attachUserDetailFaces(config, db(), 'u1', detail);
    expect(detail.profile.avatar_url).toBe('https://cdn.test/users/u1/avatar/a.webp');
    expect(detail.workspaces.map((w) => w.logo_url)).toEqual(['https://cdn.test/ws/w-old/workspaces/w-old/logo.png', null]);
  });

  it('a failed lookup leaves the rows as they were', async () => {
    const rows = await attachUserListFaces(config, fakeDb({}, ['profiles', 'workspaces']), [{ id: 'u1', avatar_url: null }]);
    expect(rows).toEqual([{ id: 'u1', avatar_url: null, workspace_logo_url: null }]);
  });
});
