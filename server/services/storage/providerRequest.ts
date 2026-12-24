/**
 * Every request the storage layer sends to a provider, and how its answer is
 * read: one deadline covers the whole exchange (headers AND body), and a body
 * is read only up to a stated length.
 *
 * The length is counted on what is kept in memory, so a compressed answer is
 * measured by what it unpacks to. A request whose answer goes on past its
 * deadline ends as a failed request; it never waits for the provider to stop.
 */

/**
 * Sends one request and hands the answer to `read`. The deadline ends both:
 * the promise rejects and the connection is closed. A body `read` left alone
 * is cancelled, so its connection is not kept waiting.
 */
export async function providerRequest<T>(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  read: (res: Response) => Promise<T> | T,
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`provider request timed out after ${timeoutMs}ms`));
      controller.abort();
    }, timeoutMs);
  });
  const answer = async (): Promise<T> => {
    const res = await fetch(url, { ...init, signal: controller.signal });
    try {
      return await read(res);
    } finally {
      if (res.body && !res.bodyUsed) void res.body.cancel().catch(() => undefined);
    }
  };
  try {
    return await Promise.race([answer(), timedOut]);
  } finally {
    clearTimeout(timer);
  }
}

/** The body up to `maxBytes`; `whole` is false when it goes on after that (the rest is not read). */
async function readStart(res: Response, maxBytes: number): Promise<{ bytes: Buffer; whole: boolean }> {
  if (!res.body) return { bytes: Buffer.alloc(0), whole: true };
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return { bytes: Buffer.concat(chunks, total), whole: true };
    if (total + value.byteLength > maxBytes) {
      void reader.cancel().catch(() => undefined);
      return { bytes: Buffer.concat([...chunks, value.subarray(0, maxBytes - total)]), whole: false };
    }
    total += value.byteLength;
    chunks.push(value);
  }
}

/** The body's bytes, or null as soon as it proves longer than `maxBytes`. */
export async function readBytes(res: Response, maxBytes: number): Promise<Buffer | null> {
  // The stated length is that of the bytes sent; unpacked they are only more.
  if (Number(res.headers.get('content-length')) > maxBytes) return null;
  const { bytes, whole } = await readStart(res, maxBytes);
  return whole ? bytes : null;
}

/** The body as text, or null as soon as it proves longer than `maxBytes`. */
export async function readText(res: Response, maxBytes: number): Promise<string | null> {
  const bytes = await readBytes(res, maxBytes);
  return bytes && new TextDecoder().decode(bytes);
}

/** An error answer in short, for a message: the code of an S3-style XML one, else the first characters of a plain text; '' for another page's markup or when it cannot be read. */
export async function readErrorText(res: Response): Promise<string> {
  try {
    const text = new TextDecoder().decode((await readStart(res, 4096)).bytes);
    return /<Code>([A-Za-z0-9._-]{1,100})<\/Code>/.exec(text)?.[1] ?? (/^\s*</.test(text) ? '' : text.slice(0, 200));
  } catch {
    return '';
  }
}
