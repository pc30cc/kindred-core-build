// @vitest-environment node
/**
 * How Super Admin → Database's migration connects to its target
 * (server/services/database/selfhostMigration.ts): sslmode means what it
 * means in libpq. `require` encrypts and takes a self-signed certificate,
 * `verify-full` refuses one, and only a string that leaves it open may end
 * up on a plain connection.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';
import { connectTarget, describeTargetError } from '../../../server/services/database/selfhostMigration';

const SSL_REQUEST = 80877103;
let secureContext: tls.SecureContext;
let withTls = true;
let server: net.Server;
let url = '';
/** Every startup message (it names the user), and what it came over. */
let startups: ('tls' | 'plain')[] = [];

/** The least of PostgreSQL's protocol that lets a client sign in. */
function signIn(socket: net.Socket, over: 'tls' | 'plain') {
  socket.once('data', () => {
    startups.push(over);
    socket.write(Buffer.from([0x52, 0, 0, 0, 8, 0, 0, 0, 0, 0x5a, 0, 0, 0, 5, 0x49])); // AuthenticationOk, ReadyForQuery
  });
}

beforeAll(async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'target-tls-'));
  const [key, cert] = [path.join(dir, 'key.pem'), path.join(dir, 'cert.pem')];
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '2', '-subj', '/CN=localhost', '-keyout', key, '-out', cert], { stdio: 'ignore' });
  secureContext = tls.createSecureContext({ key: readFileSync(key), cert: readFileSync(cert) });
  rmSync(dir, { recursive: true, force: true });
  server = net.createServer((socket) => {
    socket.on('error', () => undefined);
    socket.once('data', (first) => {
      if (first.length !== 8 || first.readInt32BE(4) !== SSL_REQUEST) {
        socket.unshift(first);
        signIn(socket, 'plain');
      } else if (!withTls) {
        socket.write('N');
      } else {
        socket.write('S');
        const secure = new tls.TLSSocket(socket, { isServer: true, secureContext });
        secure.on('error', () => undefined);
        signIn(secure, 'tls');
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  url = `postgresql://postgres:p@localhost:${(server.address() as net.AddressInfo).port}/postgres`;
});
afterAll(() => server.close());
beforeEach(() => { startups = []; withTls = true; });

async function outcome(query: string): Promise<string> {
  try {
    const client = await connectTarget(`${url}${query}`);
    await client.end();
    return startups.join();
  } catch (err) {
    return [describeTargetError(err).code, ...startups].join();
  }
}

describe('a target with a self-signed certificate', () => {
  it.each(['', '?sslmode=require', '?sslmode=prefer', '?sslmode=no-verify', '?ssl=true', '?uselibpqcompat=true&sslmode=require', '?application_name=x&sslmode=REQUIRE'])(
    'is reached encrypted with "%s"',
    async (query) => { expect(await outcome(query)).toBe('tls'); },
  );

  it.each(['?sslmode=verify-full', '?sslmode=verify-ca'])('is refused with "%s", with nothing sent to it', async (query) => {
    expect(await outcome(query)).toBe('target_tls_error');
  });

  it('is reached in the clear only when the string says so', async () => {
    expect(await outcome('?sslmode=disable')).toBe('plain');
  });
});

describe('a target without TLS', () => {
  beforeEach(() => { withTls = false; });

  it.each(['', '?sslmode=prefer', '?sslmode=disable', '?ssl=false'])('is reached in the clear with "%s"', async (query) => {
    expect(await outcome(query)).toBe('plain');
  });

  it.each(['?sslmode=require', '?sslmode=no-verify', '?sslmode=verify-full', '?ssl=true'])('is refused with "%s", with nothing sent to it', async (query) => {
    expect(await outcome(query)).toBe('target_tls_error');
  });
});
