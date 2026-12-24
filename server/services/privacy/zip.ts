/**
 * Minimal ZIP writer — store-only (no compression, method=0).
 *
 * Why a custom writer:
 *   - The project has no `archiver` / `jszip` dependency installed and the
 *     architecture rule forbids adding hidden runtime weight without
 *     reason.
 *   - Privacy exports are infrequent and bounded in size (per-job).
 *   - Store-only ZIPs are a tiny, well-specified subset of ZIP that any
 *     consumer (Finder, Explorer, unzip, 7-zip) reads correctly.
 *
 * Implements: local file headers + central directory + EOCD.
 * Limit: stays under the 4 GiB / ZIP64 boundary. Each file capped at
 * ~4 GiB. Privacy exports are far smaller than that.
 */

import * as zlib from 'zlib';

interface ZipEntry {
  name: string;
  data: Buffer;
  crc32: number;
  size: number;
  offset: number;
  modTime: number;
  modDate: number;
}

function dosTimeDate(d: Date): { time: number; date: number } {
  const time =
    ((d.getHours() & 0x1f) << 11) |
    ((d.getMinutes() & 0x3f) << 5) |
    ((Math.floor(d.getSeconds() / 2)) & 0x1f);
  const date =
    (((d.getFullYear() - 1980) & 0x7f) << 9) |
    (((d.getMonth() + 1) & 0x0f) << 5) |
    (d.getDate() & 0x1f);
  return { time, date };
}

/** `fn` over `buf` in slices, with a turn of the event loop after each: exports are built in the API process. */
export async function eachSlice(buf: Buffer, fn: (slice: Buffer) => void, size = 8 * 1024 * 1024): Promise<void> {
  for (let from = 0; from < buf.length; from += size) {
    fn(buf.subarray(from, from + size));
    await new Promise((resolve) => setImmediate(resolve));
  }
}

export class ZipBuilder {
  private entries: ZipEntry[] = [];
  private chunks: Buffer[] = [];
  private offset = 0;

  add(name: string, data: Buffer | string): void {
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8');
    this.append(name, buf, zlib.crc32(buf));
  }

  /** `add` for a large file: its checksum is worked out a slice at a time, and the event loop gets its turn in between. */
  async addLarge(name: string, buf: Buffer): Promise<void> {
    let crc = 0;
    await eachSlice(buf, (slice) => { crc = zlib.crc32(slice, crc); });
    this.append(name, buf, crc);
  }

  private append(name: string, buf: Buffer, crc32: number): void {
    const now = new Date();
    const { time, date } = dosTimeDate(now);
    const entry: ZipEntry = {
      name,
      data: buf,
      crc32,
      size: buf.length,
      offset: this.offset,
      modTime: time,
      modDate: date,
    };
    this.entries.push(entry);

    const nameBuf = Buffer.from(name, 'utf8');
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); // local file header signature
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x0800, 6); // flags: UTF-8 names
    local.writeUInt16LE(0, 8); // method: store
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(entry.crc32, 14);
    local.writeUInt32LE(entry.size, 18); // compressed
    local.writeUInt32LE(entry.size, 22); // uncompressed
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28); // extra field length

    this.chunks.push(local, nameBuf, buf);
    this.offset += local.length + nameBuf.length + buf.length;
  }

  build(): Buffer {
    const cdChunks: Buffer[] = [];
    let cdSize = 0;
    for (const e of this.entries) {
      const nameBuf = Buffer.from(e.name, 'utf8');
      const cd = Buffer.alloc(46);
      cd.writeUInt32LE(0x02014b50, 0); // central dir signature
      cd.writeUInt16LE(20, 4); // version made by
      cd.writeUInt16LE(20, 6); // version needed
      cd.writeUInt16LE(0x0800, 8); // flags: UTF-8
      cd.writeUInt16LE(0, 10); // method
      cd.writeUInt16LE(e.modTime, 12);
      cd.writeUInt16LE(e.modDate, 14);
      cd.writeUInt32LE(e.crc32, 16);
      cd.writeUInt32LE(e.size, 20);
      cd.writeUInt32LE(e.size, 24);
      cd.writeUInt16LE(nameBuf.length, 28);
      cd.writeUInt16LE(0, 30); // extra
      cd.writeUInt16LE(0, 32); // comment
      cd.writeUInt16LE(0, 34); // disk number
      cd.writeUInt16LE(0, 36); // internal attrs
      cd.writeUInt32LE(0, 38); // external attrs
      cd.writeUInt32LE(e.offset, 42);
      cdChunks.push(cd, nameBuf);
      cdSize += cd.length + nameBuf.length;
    }

    const cdOffset = this.offset;
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(0, 4); // disk
    eocd.writeUInt16LE(0, 6); // disk with cd
    eocd.writeUInt16LE(this.entries.length, 8);
    eocd.writeUInt16LE(this.entries.length, 10);
    eocd.writeUInt32LE(cdSize, 12);
    eocd.writeUInt32LE(cdOffset, 16);
    eocd.writeUInt16LE(0, 20); // comment length

    return Buffer.concat([...this.chunks, ...cdChunks, eocd]);
  }
}

// Re-export zlib for callers that want optional gzip of internal JSON.
export { zlib };