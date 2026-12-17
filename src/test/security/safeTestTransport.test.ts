import { describe, it, expect, vi } from 'vitest';
import { EventEmitter } from 'node:events';

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => ({}) }));
vi.mock('../../../server/middleware/adminBypass.js', () => ({ isGlobalAdmin: async () => false }));

const {
  createSafeTestFetch,
  SafeTransportError,
  providerHostPolicy,
  OFFICIAL_AI_PROVIDER_HOSTS,
  MAX_TEST_REDIRECTS,
  pinnedLookup,
} = await import('../../../runtime/ai/providers/safeTransport.js');

const { isBlockedIpAddress } = await import('../../../server/lib/workspaceAuth.js');

type ReqOptions = {
  agent: unknown;
  host: string;
  servername: string;
  rejectUnauthorized?: unknown;
  lookup: (host: string, opts: unknown, cb: (err: unknown, address: string, family: number) => void) => void;
};

type Hop = { status: number; headers?: Record<string, string>; body?: string; timeout?: boolean };

/** What the transport passes to `https.request`, as far as these tests read it. */
type FakeOptions = ReqOptions & {
  path: string;
  method: string;
  headers: Record<string, string>;
  timeout: number;
};

type FakeRequest = EventEmitter & {
  write?: (chunk: string) => void;
  destroy?: () => void;
  end?: () => void;
};

type FakeResponse = EventEmitter & {
  statusCode?: number;
  statusMessage?: string;
  headers?: Record<string, string>;
  destroy?: () => void;
};

/** Records every connection attempt and replays scripted hops. */
function fakeRequest(hops: Hop[]) {
  const seen: Array<{ host: string; servername: string; address: string; path: string; method: string; headers: Record<string, string>; body?: string; timeout: number }> = [];
  const rawOptions: ReqOptions[] = [];
  let i = 0;
  const impl = (options: FakeOptions, cb: (res: FakeResponse) => void) => {
    const hop = hops[Math.min(i, hops.length - 1)];
    i++;
    rawOptions.push(options);
    const req: FakeRequest = new EventEmitter();
    let written: string | undefined;
    // Resolve the pinned address by invoking the transport's lookup function.
    let address = '';
    options.lookup(options.host, {}, (_e: unknown, addr: string) => {
      address = addr;
    });
    req.write = (chunk: string) => {
      written = chunk;
    };
    req.destroy = () => {};
    req.end = () => {
      seen.push({
        host: options.host,
        servername: options.servername,
        address,
        path: options.path,
        method: options.method,
        headers: options.headers,
        body: written,
        timeout: options.timeout,
      });
      setImmediate(() => {
        if (hop.timeout) {
          req.emit('timeout');
          return;
        }
        const res: FakeResponse = new EventEmitter();
        res.statusCode = hop.status;
        res.statusMessage = 'OK';
        res.headers = hop.headers || {};
        res.destroy = () => {};
        cb(res);
        setImmediate(() => {
          if (hop.body) res.emit('data', Buffer.from(hop.body));
          res.emit('end');
        });
      });
    };
    return req;
  };
  return { impl, seen, rawOptions };
}

const publicDns = async () => [{ address: '93.184.216.34', family: 4 }];

function make(hops: Hop[], overrides: Record<string, unknown> = {}) {
  const { impl, seen, rawOptions } = fakeRequest(hops);
  const fetchImpl = createSafeTestFetch({
    lookupImpl: publicDns as never,
    requestImpl: impl as never,
    ...overrides,
  });
  return { fetchImpl, seen, rawOptions };
}

async function reasonOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return 'no_error';
  } catch (err) {
    return err instanceof SafeTransportError ? err.reason : 'other';
  }
}

describe('safe test transport — initial URL validation', () => {
  it.each([
    ['http://example.com', 'unsafe_scheme'],
    ['https://user:pass@example.com', 'credentials_not_allowed'],
    ['https://localhost', 'host_not_allowed'],
    ['https://metadata.google.internal', 'host_not_allowed'],
    ['https://svc.internal', 'host_not_allowed'],
    ['https://api.example.localhost', 'host_not_allowed'],
    ['https://127.0.0.1', 'blocked_ip'],
    ['https://169.254.169.254', 'blocked_ip'],
    ['https://10.0.0.1', 'blocked_ip'],
    ['https://192.168.1.1', 'blocked_ip'],
    ['https://[::1]', 'blocked_ip'],
    ['https://[::ffff:127.0.0.1]', 'blocked_ip'],
  ])('rejects %s', async (url, reason) => {
    const { fetchImpl, seen } = make([{ status: 200 }]);
    expect(await reasonOf(fetchImpl(url))).toBe(reason);
    expect(seen).toHaveLength(0);
  });

  it('rejects a trailing-dot bypass of an internal hostname', async () => {
    const { fetchImpl } = make([{ status: 200 }]);
    expect(await reasonOf(fetchImpl('https://metadata.google.internal./x'))).toBe('host_not_allowed');
  });
});

describe('safe test transport — DNS handling', () => {
  it('allows a public IPv4 answer', async () => {
    const { fetchImpl } = make([{ status: 200, body: '{}' }]);
    expect((await fetchImpl('https://api.openai.com/v1/chat/completions')).status).toBe(200);
  });

  it('allows a public IPv6 answer', async () => {
    const { fetchImpl } = make([{ status: 200, body: '{}' }], {
      lookupImpl: async () => [{ address: '2606:2800:220:1:248:1893:25c8:1946', family: 6 }],
    });
    expect((await fetchImpl('https://api.openai.com/v1')).status).toBe(200);
  });

  it('rejects when any answer is private', async () => {
    const { fetchImpl, seen } = make([{ status: 200 }], {
      lookupImpl: async () => [
        { address: '93.184.216.34', family: 4 },
        { address: '169.254.169.254', family: 4 },
      ],
    });
    expect(await reasonOf(fetchImpl('https://api.openai.com/v1'))).toBe('blocked_ip');
    expect(seen).toHaveLength(0);
  });

  it('rejects on DNS error and on an empty answer set', async () => {
    const a = make([{ status: 200 }], { lookupImpl: async () => { throw new Error('ENOTFOUND'); } });
    expect(await reasonOf(a.fetchImpl('https://api.openai.com/v1'))).toBe('dns_failure');
    const b = make([{ status: 200 }], { lookupImpl: async () => [] });
    expect(await reasonOf(b.fetchImpl('https://api.openai.com/v1'))).toBe('dns_failure');
  });
});

describe('safe test transport — pinning', () => {
  it('connects to the verified address while keeping hostname for TLS/SNI', async () => {
    const lookupImpl = vi.fn(async () => [{ address: '93.184.216.34', family: 4 }]);
    const { fetchImpl, seen } = make([{ status: 200, body: '{}' }], { lookupImpl });
    await fetchImpl('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: { Authorization: 'Bearer test-placeholder' },
      body: '{"a":1}',
    });
    expect(lookupImpl).toHaveBeenCalledTimes(1);
    expect(seen[0].address).toBe('93.184.216.34');
    expect(seen[0].host).toBe('api.openai.com');
    expect(seen[0].servername).toBe('api.openai.com');
    expect(seen[0].path).toBe('/v1/chat/completions');
    expect(seen[0].method).toBe('POST');
    expect(seen[0].headers.Authorization).toBe('Bearer test-placeholder');
    expect(seen[0].body).toBe('{"a":1}');
  });

  it('rebinding after validation cannot change the connected address', async () => {
    let call = 0;
    const lookupImpl = async () => {
      call++;
      return call === 1
        ? [{ address: '93.184.216.34', family: 4 }]
        : [{ address: '127.0.0.1', family: 4 }];
    };
    const { fetchImpl, seen } = make([{ status: 200, body: '{}' }], { lookupImpl });
    await fetchImpl('https://api.openai.com/v1');
    expect(seen[0].address).toBe('93.184.216.34');
    expect(call).toBe(1);
  });
});

describe('safe test transport — redirects', () => {
  it('rejects a redirect to a private IP host', async () => {
    const { fetchImpl } = make([
      { status: 302, headers: { location: 'https://169.254.169.254/latest' } },
      { status: 200 },
    ]);
    expect(await reasonOf(fetchImpl('https://api.openai.com/v1'))).toBe('redirect_blocked');
  });

  it('rejects a same-origin redirect whose re-resolved address is private', async () => {
    let call = 0;
    const lookupImpl = async () => {
      call++;
      return call === 1
        ? [{ address: '93.184.216.34', family: 4 }]
        : [{ address: '10.1.2.3', family: 4 }];
    };
    const { fetchImpl } = make(
      [{ status: 302, headers: { location: 'https://api.openai.com/x' } }, { status: 200 }],
      { lookupImpl },
    );
    expect(await reasonOf(fetchImpl('https://api.openai.com/v1'))).toBe('blocked_ip');
  });

  it('rejects a cross-host redirect for an official provider', async () => {
    const { fetchImpl } = make(
      [{ status: 302, headers: { location: 'https://evil-openai.com/v1' } }, { status: 200 }],
      { isHostAllowed: providerHostPolicy('openai') },
    );
    expect(await reasonOf(fetchImpl('https://api.openai.com/v1'))).toBe('redirect_blocked');
  });

  it('rejects a redirect without Location and one carrying credentials', async () => {
    const a = make([{ status: 302 }, { status: 200 }]);
    expect(await reasonOf(a.fetchImpl('https://api.openai.com/v1'))).toBe('redirect_blocked');
    const b = make([
      { status: 302, headers: { location: 'https://user:pass@api.openai.com/x' } },
      { status: 200 },
    ]);
    expect(await reasonOf(b.fetchImpl('https://api.openai.com/v1'))).toBe('credentials_not_allowed');
  });

  it('rejects a redirect loop / the fourth redirect', async () => {
    const { fetchImpl, seen } = make([
      { status: 302, headers: { location: 'https://a.example.com/1' } },
    ]);
    expect(await reasonOf(fetchImpl('https://a.example.com/0'))).toBe('too_many_redirects');
    expect(seen).toHaveLength(MAX_TEST_REDIRECTS + 1);
  });

  it('follows a same-origin redirect after full re-validation', async () => {
    const { fetchImpl, seen } = make([
      { status: 302, headers: { location: 'https://a.example.com/next' } },
      { status: 200, body: '{"ok":true}' },
    ]);
    const res = await fetchImpl('https://a.example.com/start');
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('{"ok":true}');
    expect(seen.map((s) => s.host)).toEqual(['a.example.com', 'a.example.com']);
    expect(seen.map((s) => s.path)).toEqual(['/start', '/next']);
  });

  it('preserves method and body across 307/308 and downgrades 303', async () => {
    const keep = make([
      { status: 307, headers: { location: 'https://a.example.com/y' } },
      { status: 200, body: '{}' },
    ]);
    await keep.fetchImpl('https://a.example.com/x', { method: 'POST', body: '{"a":1}' });
    expect(keep.seen[1].method).toBe('POST');
    expect(keep.seen[1].body).toBe('{"a":1}');

    const downgrade = make([
      { status: 303, headers: { location: 'https://a.example.com/y' } },
      { status: 200, body: '{}' },
    ]);
    await downgrade.fetchImpl('https://a.example.com/x', { method: 'POST', body: '{"a":1}' });
    expect(downgrade.seen[1].method).toBe('GET');
    expect(downgrade.seen[1].body).toBeUndefined();
  });
});

describe('safe test transport — timeout', () => {
  it('fails closed when the first request times out', async () => {
    const { fetchImpl } = make([{ status: 0, timeout: true }]);
    expect(await reasonOf(fetchImpl('https://api.openai.com/v1'))).toBe('timeout');
  });

  it('fails closed when a redirected hop times out', async () => {
    const { fetchImpl } = make([
      { status: 302, headers: { location: 'https://a.example.com/y' } },
      { status: 0, timeout: true },
    ]);
    expect(await reasonOf(fetchImpl('https://a.example.com/x'))).toBe('timeout');
  });

  it('shares one deadline across the chain', async () => {
    const { fetchImpl, seen } = make(
      [
        { status: 302, headers: { location: 'https://a.example.com/y' } },
        { status: 200, body: '{}' },
      ],
      { timeoutMs: 5000 },
    );
    await fetchImpl('https://a.example.com/x');
    expect(seen[0].timeout).toBeLessThanOrEqual(5000);
    expect(seen[1].timeout).toBeLessThanOrEqual(seen[0].timeout);
  });
});

describe('provider host policy', () => {
  it('matches official hosts exactly', () => {
    const openai = providerHostPolicy('openai');
    expect(openai?.('api.openai.com')).toBe(true);
    expect(openai?.('evil-openai.com')).toBe(false);
    expect(openai?.('api.openai.com.attacker.tld')).toBe(false);
    expect(Object.keys(OFFICIAL_AI_PROVIDER_HOSTS)).toContain('anthropic');
  });

  it('leaves self-hosted providers unrestricted by host name', () => {
    expect(providerHostPolicy('ollama')).toBeUndefined();
    expect(providerHostPolicy('azure_openai')).toBeUndefined();
  });
});

describe('safe test transport — socket isolation', () => {
  it('disables connection pooling and keeps SNI/TLS on the real hostname', async () => {
    const { fetchImpl, rawOptions } = make([{ status: 200, body: '{}' }]);
    await fetchImpl('https://api.openai.com/v1');
    const opts = rawOptions[0];
    expect(opts.agent).toBe(false);
    expect(opts.host).toBe('api.openai.com');
    expect(opts.servername).toBe('api.openai.com');
    expect('rejectUnauthorized' in opts).toBe(false);
    expect(typeof opts.lookup).toBe('function');
    let pinned = '';
    opts.lookup('api.openai.com', {}, (_e: unknown, addr: string) => {
      pinned = addr;
    });
    expect(pinned).toBe('93.184.216.34');
  });

  it('never shares an agent between two sequential requests', async () => {
    const { fetchImpl, rawOptions } = make([{ status: 200, body: '{}' }]);
    await fetchImpl('https://api.openai.com/v1');
    await fetchImpl('https://api.openai.com/v2');
    expect(rawOptions).toHaveLength(2);
    for (const o of rawOptions) expect(o.agent).toBe(false);
    expect(rawOptions[0].lookup).not.toBe(rawOptions[1].lookup);
  });

  it('applies agent:false and a fresh pinned lookup on every same-origin hop', async () => {
    let call = 0;
    const lookupImpl = async () => {
      call++;
      return [{ address: call === 1 ? '93.184.216.34' : '93.184.216.35', family: 4 }];
    };
    const { fetchImpl, rawOptions, seen } = make(
      [
        { status: 302, headers: { location: 'https://api.openai.com/v2' } },
        { status: 200, body: '{}' },
      ],
      { lookupImpl },
    );
    await fetchImpl('https://api.openai.com/v1');
    expect(rawOptions.map((o) => o.agent)).toEqual([false, false]);
    expect(rawOptions.map((o) => o.servername)).toEqual(['api.openai.com', 'api.openai.com']);
    expect(seen.map((s) => s.address)).toEqual(['93.184.216.34', '93.184.216.35']);
  });
});

describe('safe test transport — cross-origin redirects are refused', () => {
  const AUTH_HEADERS = {
    authorization: 'Bearer placeholder-not-a-secret',
    cookie: 'session=placeholder',
  };

  it.each([
    ['https://evil.example.com/x', 'redirect_blocked'],
    ['https://sub.api.example.com/x', 'redirect_blocked'],
    ['https://api.example.net/x', 'redirect_blocked'],
    ['https://93.184.216.34/x', 'redirect_blocked'],
    ['https://api.example.com:8443/x', 'redirect_blocked'],
    ['https://127.0.0.1/x', 'redirect_blocked'],
    ['https://metadata.google.internal/x', 'redirect_blocked'],
    ['http://api.example.com/x', 'unsafe_scheme'],
  ])('blocks a redirect to %s', async (location, reason) => {
    const { fetchImpl, seen } = make([
      { status: 302, headers: { location } },
      { status: 200, body: '{}' },
    ]);
    expect(
      await reasonOf(
        fetchImpl('https://api.example.com/v1', {
          method: 'POST',
          body: '{"probe":1}',
          headers: AUTH_HEADERS,
        }),
      ),
    ).toBe(reason);
    // Only the first hop ever ran: no header, cookie or body reached hop two.
    expect(seen).toHaveLength(1);
    expect(seen[0].host).toBe('api.example.com');
  });
});
describe('IPv6 link-local coverage (fe80::/10)', () => {
  it.each(['fe80::1', 'fe90::1', 'fea0::1', 'feb0::1', 'febf::1'])(
    'rejects %s as an initial URL literal',
    async (addr) => {
      const { fetchImpl } = make([{ status: 200 }]);
      expect(await reasonOf(fetchImpl(`https://[${addr}]/v1`))).toBe('blocked_ip');
    },
  );

  it.each(['fe80::1', 'fe90::1', 'fea0::1', 'feb0::1', 'febf::1'])(
    'rejects a DNS answer of %s',
    async (address) => {
      const { fetchImpl } = make([{ status: 200 }], {
        lookupImpl: async () => [{ address, family: 6 }],
      });
      expect(await reasonOf(fetchImpl('https://api.openai.com/v1'))).toBe('blocked_ip');
    },
  );

  it('blocks link-local addresses carrying a zone id', () => {
    expect(isBlockedIpAddress('fe80::1%eth0', 6)).toBe(true);
    expect(isBlockedIpAddress('febf::1%eth0', 6)).toBe(true);
  });

  it('keeps the fe80::/10 boundary exact', () => {
    expect(isBlockedIpAddress('febf::1', 6)).toBe(true);
    // fec0::1 sits outside fe80::/10; it is blocked by its own rule, the
    // deprecated site-local fec0::/10, which is never a public address.
    expect(isBlockedIpAddress('fec0::1', 6)).toBe(true);
    expect(isBlockedIpAddress('ff00::1', 6)).toBe(true);
  });

  it('blocks every IPv6 form that carries or tunnels to a private IPv4 address', () => {
    // IPv4-compatible, in the hex form Node writes for [::127.0.0.1]
    expect(isBlockedIpAddress('::7f00:1', 6)).toBe(true);
    expect(isBlockedIpAddress('::127.0.0.1', 6)).toBe(true);
    // IPv4-mapped, every spelling
    expect(isBlockedIpAddress('::ffff:7f00:1', 6)).toBe(true);
    expect(isBlockedIpAddress('0:0:0:0:0:ffff:a00:1', 6)).toBe(true);
    // NAT64 (well-known and local-use), 6to4, Teredo
    expect(isBlockedIpAddress('64:ff9b::a9fe:a9fe', 6)).toBe(true);
    expect(isBlockedIpAddress('64:ff9b:1::5', 6)).toBe(true);
    expect(isBlockedIpAddress('2002:a00:1::1', 6)).toBe(true);
    expect(isBlockedIpAddress('2001:0:4136:e378::1', 6)).toBe(true);
    // documentation and discard-only
    expect(isBlockedIpAddress('2001:db8::1', 6)).toBe(true);
    expect(isBlockedIpAddress('100::1', 6)).toBe(true);
    // ...while the same forms around a PUBLIC IPv4 stay open
    expect(isBlockedIpAddress('64:ff9b::808:808', 6)).toBe(false);
    expect(isBlockedIpAddress('2002:808:808::1', 6)).toBe(false);
    expect(isBlockedIpAddress('::ffff:8.8.8.8', 6)).toBe(false);
    expect(isBlockedIpAddress('2001:4860:4860::8888', 6)).toBe(false);
  });

  it('still blocks the other reserved IPv6 ranges', () => {
    expect(isBlockedIpAddress('::', 6)).toBe(true);
    expect(isBlockedIpAddress('::1', 6)).toBe(true);
    expect(isBlockedIpAddress('fc00::1', 6)).toBe(true);
    expect(isBlockedIpAddress('fd12::1', 6)).toBe(true);
    expect(isBlockedIpAddress('ff02::1', 6)).toBe(true);
    expect(isBlockedIpAddress('::ffff:127.0.0.1', 6)).toBe(true);
    expect(isBlockedIpAddress('2606:2800:220:1:248:1893:25c8:1946', 6)).toBe(false);
  });
});

describe('safe test transport — a real socket (Node 20+ asks the lookup for every address)', () => {
  it('answers a lookup asked with { all: true } with a list, and a plain one with the address', () => {
    const lookup = pinnedLookup({ address: '93.184.216.34', family: 4 });
    const all: unknown[] = [];
    lookup('api.example.com', { all: true }, (...args: unknown[]) => all.push(args));
    expect(all).toEqual([[null, [{ address: '93.184.216.34', family: 4 }]]]);
    const one: unknown[] = [];
    lookup('api.example.com', {}, (...args: unknown[]) => one.push(args));
    expect(one).toEqual([[null, '93.184.216.34', 4]]);
    const noOptions: unknown[] = [];
    lookup('api.example.com', (...args: unknown[]) => noOptions.push(args));
    expect(noOptions).toEqual([[null, '93.184.216.34', 4]]);
  });

  it('reaches the pinned address through node:http itself (no request seam)', async () => {
    const http = await import('node:http');
    const server = http.createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ host: req.headers.host, path: req.url }));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as { port: number };
    const asked: string[] = [];
    try {
      const fetchImpl = createSafeTestFetch({
        lookupImpl: (async (hostname: string) => {
          asked.push(hostname);
          return [{ address: '127.0.0.1', family: 4 }];
        }) as never,
        isPrivateHostAllowed: (hostname) => hostname === 'ai.internal.test',
      });
      const res = await fetchImpl(`http://ai.internal.test:${port}/v1/models`);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ host: `ai.internal.test:${port}`, path: '/v1/models' });
      expect(asked).toEqual(['ai.internal.test']);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
