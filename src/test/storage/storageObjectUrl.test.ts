/**
 * A storage request goes to the object its key names. The URL is checked after
 * it has been parsed, in every provider call, so a key that a URL parser would
 * read differently is refused before anything is sent, whoever the caller is
 * (a route, a worker, a key read back from a row or from a listing).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { StorageConfig } from '../../../server/services/storage/index.js';

const { storageObjectUrl, uploadWithConfig, deleteWithConfig, downloadWithConfig } =
  await import('../../../server/services/storage/index.js');

const WS_A = '11111111-1111-4111-8111-111111111111';
const WS_B = '22222222-2222-4222-8222-222222222222';
const BASE = 'https://storage.bunnycdn.com/zone';

describe('storageObjectUrl', () => {
  it('leaves an ordinary key as it is', () => {
    expect(storageObjectUrl(BASE, `workspace/${WS_A}/attachments/chat/2026/12/a-b_c.png`))
      .toBe(`${BASE}/workspace/${WS_A}/attachments/chat/2026/12/a-b_c.png`);
  });

  it('keeps every other character part of the name', () => {
    const name = 'گزارش 50% #1?.pdf';
    const url = new URL(storageObjectUrl(BASE, `email-attachments/${WS_A}/${name}`));
    expect(url.search + url.hash).toBe('');
    expect(decodeURIComponent(url.pathname)).toBe(`/zone/email-attachments/${WS_A}/${name}`);
  });

  it('keeps a listing prefix a folder', () => {
    expect(storageObjectUrl(BASE, `workspace/${WS_A}/`)).toBe(`${BASE}/workspace/${WS_A}/`);
  });

  it.each([
    `workspace/${WS_A}/../${WS_B}/x.png`,
    `workspace/${WS_A}/./x.png`,
    `workspace/${WS_A}/..`,
    `workspace/${WS_A}/.`,
    '..',
  ])('refuses %s', (key) => {
    expect(() => storageObjectUrl(BASE, key)).toThrow(/single object/);
  });
});

const providers: Array<[string, StorageConfig]> = [
  ['bunny_storage', { provider: 'bunny_storage', storageZone: 'zone', apiKey: 'k', cdnUrl: 'cdn.example.com' }],
  ['s3', { provider: 's3', bucket: 'b', s3Region: 'eu-west-1', accessKeyId: 'a', secretAccessKey: 's' }],
  ['local', { provider: 'local', localPath: '/tmp/webyar-storage-object-url-test', publicUrl: 'https://files.example.com' }],
];

describe.each(providers)('%s', (_name, config) => {
  const sent: string[] = [];
  const realFetch = globalThis.fetch;

  beforeEach(() => {
    sent.length = 0;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      sent.push(`${init?.method ?? 'GET'} ${new URL(String(input)).pathname}`);
      return new Response('', { status: 200 });
    }) as typeof fetch;
  });
  afterEach(() => { globalThis.fetch = realFetch; });

  /** What the call did: an unsuccessful answer or a rejection, never a request. */
  async function refused(run: () => Promise<{ success: boolean }>): Promise<boolean> {
    try {
      return !(await run()).success;
    } catch {
      return true;
    }
  }

  it.each([
    `workspace/${WS_A}/../${WS_B}/x.png`,
    `workspace/${WS_A}/../../..`,
  ])('sends nothing for %s', async (key) => {
    expect(await refused(() => uploadWithConfig(config, { fileKey: key, data: Buffer.from('x'), contentType: 'image/png' }))).toBe(true);
    if (config.provider !== 'local') expect(await refused(() => deleteWithConfig(config, key))).toBe(true);
    expect(await refused(() => downloadWithConfig(config, key))).toBe(true);
    expect(sent).toEqual([]);
  });
});
