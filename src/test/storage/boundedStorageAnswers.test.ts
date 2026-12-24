// @vitest-environment node
/**
 * What a storage host answers is read up to a stated length and within one
 * deadline that covers headers and body (services/storage/providerRequest.ts):
 * a file only up to the length the caller knows it has, a listing up to what
 * a listing can be, an error text for its first characters. The length is
 * counted on the unpacked bytes. It matters most for a storage a workspace
 * runs itself (`untrustedEndpoint`), whose answers nobody here chose.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import zlib from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  deleteWithConfig,
  downloadRangeWithConfig,
  downloadWithConfig,
  listWithConfig,
  uploadWithConfig,
  type StorageConfig,
} from '../../../server/services/storage/index';

const WS = '11111111-1111-4111-8111-111111111111';
const KEY = `workspace/${WS}/exports/privacy/job.zip`;
const MB = 1024 * 1024;

let server: http.Server | null = null;

async function serve(handler: http.RequestListener): Promise<StorageConfig> {
  server = http.createServer(handler);
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    provider: 's3', endpoint: `http://127.0.0.1:${port}`, bucket: 'exports', accessKeyId: 'a', secretAccessKey: 's', untrustedEndpoint: true,
  };
}

/** A body that starts and never ends, whatever the caller does. */
const endless = (status: number) => async () => new Response(new ReadableStream<Uint8Array>({
  start(controller) { controller.enqueue(new Uint8Array([60])); },
}), { status });

const OWN: StorageConfig = { provider: 's3', endpoint: 'https://files.example.com', bucket: 'exports', accessKeyId: 'a', secretAccessKey: 's', untrustedEndpoint: true };

afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  if (server) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server!.close(() => resolve()));
    server = null;
  }
});

describe('the length of what is read', () => {
  it('a file is read whole when it has the length the caller knows', async () => {
    const file = Buffer.alloc(300_000, 7);
    const config = await serve((_req, res) => res.end(file));
    const result = await downloadWithConfig(config, KEY, { maxBytes: file.length });
    expect(result.success).toBe(true);
    expect(result.data?.equals(file)).toBe(true);
  });

  it('a compressed answer counts by what it unpacks to, and is not unpacked further', async () => {
    const packed = zlib.gzipSync(Buffer.alloc(64 * MB));
    const config = await serve((_req, res) => {
      res.setHeader('content-encoding', 'gzip');
      res.end(packed);
    });
    expect(packed.length).toBeLessThan(MB);
    const before = process.memoryUsage().arrayBuffers;
    const result = await downloadWithConfig(config, KEY, { maxBytes: MB });
    expect(result.success).toBe(false);
    expect(result.data).toBeUndefined();
    expect(process.memoryUsage().arrayBuffers - before).toBeLessThan(32 * MB);
  });

  it('an answer that goes on after the file is refused, whether it states its length or not', async () => {
    let written = 0;
    const config = await serve((req, res) => {
      if (req.url?.includes('stated')) res.setHeader('content-length', String(50 * MB));
      const more = () => { while (!res.destroyed && res.write(Buffer.alloc(64 * 1024))) written += 64 * 1024; };
      res.on('drain', more);
      more();
    });
    expect((await downloadWithConfig(config, KEY, { maxBytes: 100_000 })).success).toBe(false);
    expect((await downloadWithConfig(config, `workspace/${WS}/stated.zip`, { maxBytes: 100_000 })).success).toBe(false);
    expect(written).toBeLessThan(50 * MB);
  });

  it('a listing longer than a page can be is a failure, never a shorter listing', async () => {
    const config = await serve((_req, res) => res.end(`<ListBucketResult>${'<Key>workspace/x/a.zip</Key>'.repeat(400_000)}</ListBucketResult>`));
    const listed = await listWithConfig(config, `workspace/${WS}/`);
    expect(listed.success).toBe(false);
    expect(listed.keys).toBeUndefined();
  });

  it('the platform\'s own storage serves a file at whatever length it was stored', async () => {
    const own = await serve((_req, res) => res.end(Buffer.alloc(9 * MB)));
    const platform = { ...own, untrustedEndpoint: undefined };
    expect((await downloadWithConfig(platform, KEY)).data?.length).toBe(9 * MB);
    expect((await downloadRangeWithConfig(platform, KEY)).data?.length).toBe(9 * MB);
  });
});

describe('one deadline for headers and body', () => {
  it('a refused upload whose error text never ends is a failed upload', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', endless(500));
    const pending = uploadWithConfig(OWN, { fileKey: KEY, data: Buffer.from('zip'), contentType: 'application/zip' }).catch((e: Error) => e);
    await vi.advanceTimersByTimeAsync(121_000);
    expect(String(await pending)).toMatch(/timed out/);
  });

  it('an error text is quoted by its first characters', async () => {
    const config = await serve((_req, res) => { res.statusCode = 403; res.end(`AccessDenied ${'x'.repeat(MB)}`); });
    const result = await uploadWithConfig(config, { fileKey: KEY, data: Buffer.from('zip'), contentType: 'application/zip' });
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/^S3 upload failed: 403 AccessDenied x+$/);
    expect(result.error!.length).toBeLessThan(300);
  });

  it('an XML error text is quoted by its code', async () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?><Error>${'<Detail>x</Detail>'.repeat(30)}<Code>SignatureDoesNotMatch</Code><Message>No.</Message></Error>`;
    const config = await serve((_req, res) => { res.statusCode = 403; res.end(xml); });
    const result = await uploadWithConfig(config, { fileKey: KEY, data: Buffer.from('zip'), contentType: 'application/zip' });
    expect(result.error).toBe('S3 upload failed: 403 SignatureDoesNotMatch');
  });

  it("a page of markup without a code is not quoted; the status is", async () => {
    const config = await serve((_req, res) => { res.statusCode = 502; res.end('<html><body>Bad gateway 10.0.0.1</body></html>'); });
    const result = await uploadWithConfig(config, { fileKey: KEY, data: Buffer.from('zip'), contentType: 'application/zip' });
    expect(result.error).toBe('S3 upload failed: 502 ');
  });

  it('a download, a listing and a delete end too', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', endless(200));
    const download = downloadWithConfig(OWN, KEY).catch((e: Error) => e);
    const listing = listWithConfig(OWN, `workspace/${WS}/`);
    vi.stubGlobal('fetch', () => new Promise(() => undefined));
    const deletion = deleteWithConfig(OWN, KEY).catch((e: Error) => e);
    await vi.advanceTimersByTimeAsync(5 * 60_000 + 1_000);
    expect(String(await download)).toMatch(/timed out/);
    expect(await listing).toMatchObject({ success: false });
    expect(String(await deletion)).toMatch(/timed out/);
  });
});
