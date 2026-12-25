/**
 * Text of a PDF, read in a process of its own.
 *
 * A PDF's size says nothing about the work in it: a few KB can inflate to
 * hundreds of MB of drawing operators, and pdf.js works through them in one
 * synchronous stretch. Read in the worker's own process, one file stopped
 * every loop of the container (the job's lease heartbeat included) for as long
 * as it took, and could use up its memory. So the parse runs in a child with
 * no environment, and the parent ends it when it takes too long or grows too
 * large. The work is page by page: at the text cap, or when the time for
 * whole documents is up, what was read so far is the answer (`truncated`).
 *
 * A page with right-to-left letters is put together from its glyphs
 * (pdfRtlText.mjs), which takes all its drawing operators into memory. A file
 * whose drawings are too much for that is read once more as pdf.js gives it.
 */
import { fork } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface PdfTextLimits {
  /** Characters kept; the pages after it are not read. */
  maxChars: number;
  /** After this no further page is begun. */
  softTimeoutMs: number;
  /** After this the child is ended, also in the middle of a page. */
  timeoutMs: number;
  /** V8 heap of the child, MB. */
  maxHeapMb: number;
  /** Resident memory of the child, MB (Linux; elsewhere only the heap cap holds). */
  maxRssMb: number;
}

export const PDF_TEXT_LIMITS: Omit<PdfTextLimits, 'maxChars'> = {
  softTimeoutMs: 60_000,
  timeoutMs: 90_000,
  maxHeapMb: 512,
  maxRssMb: 1024,
};

export interface PdfText {
  text: string;
  pageCount: number;
  truncated: boolean;
}

/**
 * Why no text came back. `unreadable` carries the parser's own message;
 * `ended` is a child gone without an answer, as V8 ends one whose heap is full.
 */
export type PdfTextFailure = 'unavailable' | 'unreadable' | 'time_limit' | 'memory_limit' | 'ended';

export class PdfTextError extends Error {
  constructor(readonly reason: PdfTextFailure, message: string = reason) {
    super(message);
  }
}

/** Sent before the first page that is read from its glyphs. */
type ChildNotice = { fromGlyphs: true };

type ChildAnswer =
  | ({ ok: true } & PdfText)
  | { ok: false; unavailable?: boolean; message: string };

const CHILD = join(dirname(fileURLToPath(import.meta.url)), 'pdfText.child.mjs');
const RSS_CHECK_MS = 250;

/** Resident memory of a process in MB, or null where /proc does not say. */
async function residentMb(pid: number | undefined): Promise<number | null> {
  try {
    const kb = /^VmRSS:\s+(\d+) kB/m.exec(await readFile(`/proc/${pid}/status`, 'utf8'))?.[1];
    return kb ? Number(kb) / 1024 : null;
  } catch { return null; }
}

export async function extractPdfText(data: Uint8Array, limits: PdfTextLimits): Promise<PdfText> {
  const reading = { fromGlyphs: false };
  try {
    return await readInChild(data, limits, reading);
  } catch (err) {
    const tooLarge = err instanceof PdfTextError && (err.reason === 'memory_limit' || err.reason === 'ended');
    if (!tooLarge || !reading.fromGlyphs) throw err;
    return readInChild(data, limits, null);
  }
}

/** One reading of the file. `reading` says whether it came to a page read from its glyphs; null: no page is. */
function readInChild(data: Uint8Array, limits: PdfTextLimits, reading: { fromGlyphs: boolean } | null): Promise<PdfText> {
  return new Promise((resolve, reject) => {
    const child = fork(CHILD, [], {
      execArgv: [`--max-old-space-size=${limits.maxHeapMb}`],
      env: {},
      serialization: 'advanced',
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });

    let settled = false;
    const settle = (end: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      clearInterval(memory);
      process.removeListener('exit', kill);
      kill();
      end();
    };
    const fail = (reason: PdfTextFailure, message?: string) => settle(() => reject(new PdfTextError(reason, message)));
    const kill = () => { child.kill('SIGKILL'); };
    process.once('exit', kill);

    const deadline = setTimeout(() => fail('time_limit'), limits.timeoutMs);
    const memory = setInterval(() => {
      void residentMb(child.pid).then((mb) => { if (mb !== null && mb > limits.maxRssMb) fail('memory_limit'); });
    }, RSS_CHECK_MS);

    child.on('message', (raw) => {
      const answer = raw as ChildNotice | ChildAnswer;
      if ('fromGlyphs' in answer) {
        if (reading) reading.fromGlyphs = true;
      } else if (answer.ok === true) {
        const { text, pageCount, truncated } = answer;
        settle(() => resolve({ text, pageCount, truncated }));
      } else {
        fail(answer.unavailable ? 'unavailable' : 'unreadable', answer.message);
      }
    });
    child.on('error', (err) => fail('unavailable', err.message));
    child.once('exit', (code, signal) => fail('ended', `pdf parser ended (${signal ?? code})`));
    child.send(
      { data, maxChars: limits.maxChars, softTimeoutMs: limits.softTimeoutMs, glyphs: reading !== null },
      (err) => { if (err) fail('unavailable', err.message); },
    );
  });
}
