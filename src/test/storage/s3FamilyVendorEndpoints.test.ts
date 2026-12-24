/**
 * An S3-compatible vendor whose form asks for the account or the region is
 * reached on that vendor's own host, never on Amazon's; an address typed by
 * hand wins. And the form offers only vendors this server can drive.
 */
import { describe, it, expect } from 'vitest';
import { storageConfigFromRecord, getFileUrlWithConfig, listWithConfig, SUPPORTED_STORAGE_PROVIDERS } from '../../../server/services/storage/index.js';
import { describeUrlCapability } from '../../../server/services/storage/urlResolver.js';
import { PROVIDER_SCHEMAS } from '@/features/providers/schemas';

const keys = { access_key_id: 'ak', secret_access_key: 'sk', bucket: 'files' };
const KEY = 'platform/logo.png';

describe('the S3 host of each vendor', () => {
  it('Cloudflare R2: the account\'s host, region auto', async () => {
    const config = storageConfigFromRecord('cloudflare_r2', { ...keys, account_id: ' abc123 ' });
    expect(config.endpoint).toBe('https://abc123.r2.cloudflarestorage.com');
    expect(config.s3Region).toBe('auto');
    const real = globalThis.fetch;
    let asked = '';
    globalThis.fetch = (async (url: string) => { asked = String(url); return new Response('<ListBucketResult><IsTruncated>false</IsTruncated></ListBucketResult>'); }) as typeof fetch;
    try { await listWithConfig(config, 'platform/'); } finally { globalThis.fetch = real; }
    expect(asked.startsWith('https://abc123.r2.cloudflarestorage.com/files?')).toBe(true);
  });

  it('DigitalOcean Spaces: the region\'s host', () => {
    const config = storageConfigFromRecord('do_spaces', { ...keys, region: 'nyc3' });
    expect(config.endpoint).toBe('https://nyc3.digitaloceanspaces.com');
    expect(getFileUrlWithConfig(config, KEY)).toBe('https://nyc3.digitaloceanspaces.com/files/platform/logo.png');
  });

  it('an endpoint typed by hand wins, and a value that is no plain name builds no host', () => {
    expect(storageConfigFromRecord('cloudflare_r2', { ...keys, account_id: 'abc', endpoint: 'https://abc.eu.r2.cloudflarestorage.com' }).endpoint)
      .toBe('https://abc.eu.r2.cloudflarestorage.com');
    expect(storageConfigFromRecord('cloudflare_r2', { ...keys, account_id: 'abc@example.com/' }).endpoint).toBeUndefined();
    expect(storageConfigFromRecord('do_spaces', { ...keys, region: 'example.com/' }).endpoint).toBeUndefined();
  });

  it('Amazon S3 and MinIO are read as before', () => {
    expect(storageConfigFromRecord('s3', { ...keys, region: 'eu-west-1' })).toMatchObject({ endpoint: undefined, s3Region: 'eu-west-1' });
    expect(storageConfigFromRecord('minio', { access_key: 'a', secret_key: 's', bucket: 'b', endpoint: 'http://minio.local:9000' }))
      .toMatchObject({ endpoint: 'http://minio.local:9000', s3Region: undefined });
  });

  it('R2 makes links only over its public address', () => {
    const bare = storageConfigFromRecord('cloudflare_r2', { ...keys, account_id: 'abc' });
    expect(getFileUrlWithConfig(bare, KEY)).toBeNull();
    expect(describeUrlCapability(bare).capable).toBe(false);
    const served = storageConfigFromRecord('cloudflare_r2', { ...keys, account_id: 'abc', public_url: 'https://files.example.com' });
    expect(getFileUrlWithConfig(served, KEY)).toBe('https://files.example.com/platform/logo.png');
  });
});

describe('the storage vendors the form offers', () => {
  it('has a server driver for each, and marks the others as not available yet', () => {
    const vendors = PROVIDER_SCHEMAS.storage.vendors;
    const offered = vendors.filter((v) => !v.comingSoon).map((v) => v.name);
    for (const name of offered) expect(SUPPORTED_STORAGE_PROVIDERS, name).toContain(name);
    expect(vendors.filter((v) => v.comingSoon).map((v) => v.name).sort())
      .toEqual(['azure_blob', 'backblaze_b2', 'gcs', 'supabase', 'wasabi']);
    expect(vendors.find((v) => v.name === 'cloudflare_r2')?.fields.find((f) => f.key === 'public_url')?.required).toBe(true);
  });

  it('marks Firebase as not available from the notification providers', () => {
    expect(PROVIDER_SCHEMAS.notification.vendors.find((v) => v.name === 'firebase_fcm')?.comingSoon).toBe(true);
  });
});
