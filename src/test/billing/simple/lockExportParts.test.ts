/* eslint-disable @typescript-eslint/no-explicit-any -- the Supabase double is intentionally loose. */
/**
 * The export of locked chats is written in parts of a bounded size
 * (locks/exportWorker.ts): however many messages there are, no part is one
 * string beyond what the runtime can build, the messages of all chats are
 * never held at once, and other work gets its turn between two parts.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { crc32 } from 'node:zlib';

const WS = '11111111-1111-4111-8111-111111111111';
type Row = Record<string, any>;
const data: Record<string, Row[]> = {};

function query(table: string) {
  const filters: Array<(r: Row) => boolean> = [];
  let range: [number, number] = [0, 999];
  const q: any = {
    select: () => q,
    order: () => q,
    eq: (c: string, v: unknown) => { filters.push((r) => r[c] === v); return q; },
    in: (c: string, v: unknown[]) => { const s = new Set(v); filters.push((r) => s.has(r[c])); return q; },
    range: (a: number, b: number) => { range = [a, b]; return q; },
    then: (ok: any, bad: any) => Promise.resolve({
      data: (data[table] ?? []).filter((r) => filters.every((f) => f(r))).slice(range[0], range[1] + 1), error: null,
    }).then(ok, bad),
  };
  return q;
}
vi.mock('../../../../server/supabase.js', () => ({
  getServiceClient: () => ({
    from: query,
    rpc: () => ({ range: async (a: number, b: number) => ({ data: data.conversations.map((c) => c.id).slice(a, b + 1), error: null }) }),
  }),
}));

const { buildLockedExportZip, LOCK_EXPORT_PART_CHARS } = await import('../../../../server/services/billing/locks/exportWorker.js');

/** The entries of a store-only ZIP, their checksums verified. */
function entries(zip: Buffer): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  for (let at = 0; zip.readUInt32LE(at) === 0x04034b50;) {
    const size = zip.readUInt32LE(at + 18);
    const nameLength = zip.readUInt16LE(at + 26);
    const name = zip.subarray(at + 30, at + 30 + nameLength).toString('utf8');
    const body = zip.subarray(at + 30 + nameLength, at + 30 + nameLength + size);
    expect(crc32(body)).toBe(zip.readUInt32LE(at + 14));
    out.set(name, body);
    at += 30 + nameLength + size;
  }
  return out;
}

function chats(n: number, perChat: number, chars: number): void {
  data.conversations = Array.from({ length: n }, (_, i) => ({ id: randomUUID(), workspace_id: WS, subject: `chat ${i}` }));
  data.conversation_messages = data.conversations.flatMap((c, i) =>
    Array.from({ length: perChat }, (_, m) => ({ id: randomUUID(), conversation_id: c.id, content: `${i}/${m} ${'س'.repeat(chars)}` })));
  data.conversation_attachments = [];
}
const build = async () => {
  const built = await buildLockedExportZip({} as any, { id: randomUUID(), workspace_id: WS, kinds: ['conversation'] });
  const files = entries(built.buffer);
  return { ...built, files, parts: [...files.keys()].filter((n) => /^conversations(-\d+)?\.json$/.test(n)) };
};

beforeEach(() => { for (const k of Object.keys(data)) delete data[k]; });

describe('the chats of a locked-data export', () => {
  it('are one file while they are few', async () => {
    chats(3, 2, 10);
    const { files, parts, counts } = await build();
    expect(parts).toEqual(['conversations.json']);
    const rows = JSON.parse(files.get('conversations.json')!.toString('utf8'));
    expect(rows.map((r: Row) => [r.subject, r.messages.length])).toEqual([['chat 0', 2], ['chat 1', 2], ['chat 2', 2]]);
    expect(counts).toMatchObject({ conversation: 3, messages: 6 });
  });

  it('are an empty list when there is none', async () => {
    chats(0, 0, 0);
    const { files, parts } = await build();
    expect(parts).toEqual(['conversations.json']);
    expect(JSON.parse(files.get('conversations.json')!.toString('utf8'))).toEqual([]);
  });

  it('are written in bounded parts when they are many, each chat once with its messages', async () => {
    chats(450, 3, 20_000);
    let turns = 0;
    const other = setInterval(() => { turns += 1; }, 0);
    let result: Awaited<ReturnType<typeof build>>;
    try {
      result = await build();
    } finally {
      clearInterval(other);
    }
    const { files, parts, counts } = result;
    expect(parts.length).toBeGreaterThanOrEqual(3);
    expect(parts.slice(0, 3)).toEqual(['conversations.json', 'conversations-2.json', 'conversations-3.json']);
    const rows = parts.flatMap((name) => {
      const text = files.get(name)!.toString('utf8');
      expect(text.length).toBeLessThanOrEqual(LOCK_EXPORT_PART_CHARS + 10);
      return JSON.parse(text) as Row[];
    });
    expect(rows.map((r) => r.subject)).toEqual(data.conversations.map((c) => c.subject));
    expect(rows.every((r, i) => r.messages.length === 3 && r.messages[2].content.startsWith(`${i}/2 `))).toBe(true);
    expect(counts).toMatchObject({ conversation: 450, messages: 1350 });
    expect(turns).toBeGreaterThanOrEqual(parts.length - 1);
    expect(files.get('README.txt')!.toString('utf8')).toContain('conversations-2.json');
  });
});
