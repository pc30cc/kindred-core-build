/**
 * A privacy export is only ever read back through the backend, so the
 * platform's "Local persistent disk" policy needs no public address to keep
 * one: the export lands and is read back. An ordinary upload, whose file is
 * linked to, still does.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let dir: string;

vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => ({
    from: (table: string) => {
      const q: Record<string, unknown> = {};
      for (const m of ['select', 'eq', 'order', 'limit']) q[m] = () => q;
      q.maybeSingle = async () => ({
        data: table === 'app_runtime_config' ? { value: { provider: 'local', config: { local_path: dir } } } : null, error: null,
      });
      return q;
    },
  }),
}));

const { resolvePrivacyStoragePolicy } = await import('../../../server/services/privacy/storageResolver.js');
const { downloadWithConfig, uploadWithConfig } = await import('../../../server/services/storage/index.js');

const WS = '11111111-1111-4111-8111-111111111111';
const file = { fileKey: `workspace/${WS}/exports/privacy/22222222-2222-4222-8222-222222222222.zip`, data: Buffer.from('zip'), contentType: 'application/zip' };

beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'privacy-local-')); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

describe('privacy exports on the local disk', () => {
  it('an export is kept and read back without a public address', async () => {
    const { config } = await resolvePrivacyStoragePolicy({} as never, WS);
    const upload = await uploadWithConfig(config, file);
    expect(upload).toMatchObject({ success: true, fileKey: file.fileKey });
    expect(upload.url).toBeUndefined();
    const back = await downloadWithConfig(config, file.fileKey);
    expect(back.data?.toString()).toBe('zip');
  });

  it('an ordinary upload still needs one', async () => {
    expect(await uploadWithConfig({ provider: 'local', localPath: dir }, file))
      .toEqual({ success: false, error: 'local_storage_public_url_unconfigured' });
  });
});
