/**
 * Minimal streaming ZIP writer, for the read-only recording archives
 * (recordingArchive.ts).
 *
 * Recordings are already-compressed media (mp4/mp3/m4a/ogg/webm), so nothing
 * is compressed: each entry is a deflate stream of stored blocks. That is the
 * form a ZIP may be written in without knowing an entry's checksum before its
 * bytes (the checksum follows them, in a data descriptor), and every reader
 * opens it. The sizes are known, so `zipLength` gives the exact
 * Content-Length before the first byte, and only the piece being written is
 * ever in memory.
 *
 * This module is intentionally read-only — it never touches storage or
 * the database.
 */
import { crc32 } from 'node:zlib';

/** The most a stored block holds (its length field is 16 bits). */
const BLOCK = 0xffff;
const BLOCK_HEADER = 5;
const LOCAL_HEADER = 30;
const DESCRIPTOR = 16;
const CENTRAL_HEADER = 46;
const END_RECORD = 22;
/** UTF-8 names, and sizes and checksum in the data descriptor. */
const FLAGS = 0x0808;
const METHOD_DEFLATE = 8;

// DOS time/date encoding for the ZIP local/central headers.
function dosTime(d: Date): { time: number; date: number } {
  const time = ((d.getUTCHours() & 0x1f) << 11) | ((d.getUTCMinutes() & 0x3f) << 5) | ((Math.floor(d.getUTCSeconds() / 2)) & 0x1f);
  const date = (((d.getUTCFullYear() - 1980) & 0x7f) << 9) | (((d.getUTCMonth() + 1) & 0xf) << 5) | (d.getUTCDate() & 0x1f);
  return { time, date };
}

export interface ZipEntry {
  /** Name inside the archive. Forward-slashes, no leading slash. */
  name: string;
  /** The exact number of bytes `data` yields. */
  size: number;
  data: AsyncIterable<Buffer> | Iterable<Buffer>;
  /** Optional mtime; defaults to now. */
  mtime?: Date;
}

/** An entry's bytes inside the archive: its own, and one header per stored block (an empty one has one). */
function packedSize(size: number): number {
  return size + BLOCK_HEADER * Math.max(1, Math.ceil(size / BLOCK));
}

/** The exact length of the archive `zipStream` writes for these entries. */
export function zipLength(entries: ReadonlyArray<Pick<ZipEntry, 'name' | 'size'>>): number {
  return entries.reduce((sum, entry) => {
    const name = Buffer.byteLength(entry.name, 'utf8');
    return sum + LOCAL_HEADER + name + packedSize(entry.size) + DESCRIPTOR + CENTRAL_HEADER + name;
  }, END_RECORD);
}

function blockHeader(length: number, last: boolean): Buffer {
  const header = Buffer.alloc(BLOCK_HEADER);
  header.writeUInt8(last ? 1 : 0, 0);
  header.writeUInt16LE(length, 1);
  header.writeUInt16LE(length ^ 0xffff, 3);
  return header;
}

/**
 * The archive, piece by piece, reading each entry as its turn comes. Throws
 * when an entry yields more or fewer bytes than its size: an archive that
 * ends normally is whole. Meant for the caps of its caller (far below the
 * 4 GB of a plain ZIP).
 */
export async function* zipStream(entries: ReadonlyArray<ZipEntry>): AsyncGenerator<Buffer, void, undefined> {
  const central: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const { size } = entry;
    const { time, date } = dosTime(entry.mtime ?? new Date());

    const local = Buffer.alloc(LOCAL_HEADER);
    local.writeUInt32LE(0x04034b50, 0);   // signature
    local.writeUInt16LE(20, 4);           // version needed
    local.writeUInt16LE(FLAGS, 6);
    local.writeUInt16LE(METHOD_DEFLATE, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    // 14..25: checksum and sizes, in the data descriptor
    local.writeUInt16LE(name.length, 26);
    yield Buffer.concat([local, name]);

    let crc = 0;
    let written = 0;
    if (size === 0) yield blockHeader(0, true);
    for await (const chunk of entry.data) {
      if (written + chunk.length > size) throw new Error('zip_entry_size_mismatch');
      crc = crc32(chunk, crc);
      for (let at = 0; at < chunk.length;) {
        const inBlock = written % BLOCK;
        if (inBlock === 0) {
          const length = Math.min(BLOCK, size - written);
          yield blockHeader(length, written + length === size);
        }
        const part = chunk.subarray(at, at + BLOCK - inBlock);
        yield part;
        at += part.length;
        written += part.length;
      }
    }
    if (written !== size) throw new Error('zip_entry_size_mismatch');

    const descriptor = Buffer.alloc(DESCRIPTOR);
    descriptor.writeUInt32LE(0x08074b50, 0);
    descriptor.writeUInt32LE(crc, 4);
    descriptor.writeUInt32LE(packedSize(size), 8);
    descriptor.writeUInt32LE(size, 12);
    yield descriptor;

    const header = Buffer.alloc(CENTRAL_HEADER);
    header.writeUInt32LE(0x02014b50, 0);
    header.writeUInt16LE(20, 4);          // version made by
    header.writeUInt16LE(20, 6);          // version needed
    header.writeUInt16LE(FLAGS, 8);
    header.writeUInt16LE(METHOD_DEFLATE, 10);
    header.writeUInt16LE(time, 12);
    header.writeUInt16LE(date, 14);
    header.writeUInt32LE(crc, 16);
    header.writeUInt32LE(packedSize(size), 20);
    header.writeUInt32LE(size, 24);
    header.writeUInt16LE(name.length, 28);
    // 30..41: no extra field, comment, disk number or attributes
    header.writeUInt32LE(offset, 42);
    central.push(header, name);
    offset += LOCAL_HEADER + name.length + packedSize(size) + DESCRIPTOR;
  }

  const directory = Buffer.concat(central);
  const end = Buffer.alloc(END_RECORD);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);   // entries on this disk
  end.writeUInt16LE(entries.length, 10);  // total entries
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  yield Buffer.concat([directory, end]);
}

/**
 * Sanitize a per-entry filename so we never write absolute paths or
 * path-traversal sequences into the archive. Returns a safe basename.
 */
export function safeArchiveName(raw: string, fallback: string): string {
  const trimmed = String(raw || '').replace(/\\/g, '/').split('/').pop() || '';
  // [^\u0020-\uFFFF] is exactly the C0 control range \u0000-\u001F.
  const cleaned = trimmed.replace(/[^\u0020-\uFFFF]|["*:<>?|]/g, '_').replace(/^\.+/, '').trim();
  return cleaned || fallback;
}
