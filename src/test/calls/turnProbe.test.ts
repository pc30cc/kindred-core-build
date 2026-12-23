// @vitest-environment node
/**
 * deploy/iran-relay/turn_probe.py checks that a TURN server relays to LiveKit
 * and to nobody else: our relay's, with a credential minted from its shared
 * secret, and LiveKit's own, with one a participant was given. A server may
 * refuse a peer with 403 or with an error that carries no code.
 *
 * It runs here against a small TURN server on the loopback address.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { createHash, createHmac } from 'node:crypto';
import dgram from 'node:dgram';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const LIVEKIT = '127.0.0.1';
const COOKIE = Buffer.from([0x21, 0x12, 0xa4, 0x42]);
const ALLOCATE = 0x003;
const PERMISSION = 0x008;
const SUCCESS = 0x100;
const ERROR = 0x110;
const DATA = 0x017;

const attr = (kind: number, value: Buffer) => {
  const head = Buffer.alloc(4);
  head.writeUInt16BE(kind, 0);
  head.writeUInt16BE(value.length, 2);
  return Buffer.concat([head, value, Buffer.alloc((4 - (value.length % 4)) % 4)]);
};
const message = (type: number, txid: Buffer, attrs: Buffer[]) => {
  const body = Buffer.concat(attrs);
  const head = Buffer.alloc(4);
  head.writeUInt16BE(type, 0);
  head.writeUInt16BE(body.length, 2);
  return Buffer.concat([head, COOKIE, txid, body]);
};
const errorCode = (code: number) => attr(0x0009, Buffer.from([0, 0, Math.floor(code / 100), code % 100]));
const xorAddress = (ip: string) => Buffer.from([0, 1, 0x21 ^ 0x0d, 0x12 ^ 0x96, ...ip.split('.').map((n, i) => Number(n) ^ COOKIE[i])]);
const readIp = (value: Buffer) => [...value.subarray(4, 8)].map((n, i) => n ^ COOKIE[i]).join('.');

function attributes(data: Buffer): Map<number, { value: Buffer; at: number }> {
  const out = new Map<number, { value: Buffer; at: number }>();
  for (let at = 20; at + 4 <= data.length;) {
    const size = data.readUInt16BE(at + 2);
    out.set(data.readUInt16BE(at), { value: data.subarray(at + 4, at + 4 + size), at });
    at += 4 + size + ((4 - (size % 4)) % 4);
  }
  return out;
}

const cleanups: (() => void)[] = [];
afterEach(() => { for (const done of cleanups.splice(0)) done(); });

/** A TURN server that answers the peers `refuse` names with that code (0: an error without one). */
async function turnServer(password: (username: string) => string, refuse: (ip: string) => number | null): Promise<number> {
  const server = dgram.createSocket('udp4');
  cleanups.push(() => server.close());
  server.on('message', (data, from) => {
    const type = data.readUInt16BE(0);
    const txid = data.subarray(8, 20);
    const attrs = attributes(data);
    const reply = (answer: Buffer) => server.send(answer, from.port, from.address);
    if (type === 0x016) { // Send indication: the peer answers its Binding
      const inner = attrs.get(0x0013)!.value.subarray(8, 20);
      reply(message(DATA, txid, [
        attr(0x0012, attrs.get(0x0012)!.value),
        attr(0x0013, message(SUCCESS | 0x001, inner, [attr(0x0020, xorAddress(LIVEKIT))])),
      ]));
      return;
    }
    const integrity = attrs.get(0x0008);
    if (!integrity) {
      reply(message(ERROR | type, txid, [errorCode(401), attr(0x0014, Buffer.from('realm')), attr(0x0015, Buffer.from('nonce'))]));
      return;
    }
    const username = attrs.get(0x0006)!.value.toString();
    const signed = Buffer.from(data.subarray(0, integrity.at));
    signed.writeUInt16BE(integrity.at + 24 - 20, 2);
    const key = createHash('md5').update(`${username}:realm:${password(username)}`).digest();
    if (!createHmac('sha1', key).update(signed).digest().equals(integrity.value)) {
      reply(message(ERROR | type, txid, [errorCode(401)]));
    } else if (type === ALLOCATE) {
      reply(message(SUCCESS | type, txid, [attr(0x0016, xorAddress(LIVEKIT)), attr(0x000d, Buffer.from([0, 0, 2, 88]))]));
    } else if (type === PERMISSION) {
      const code = refuse(readIp(attrs.get(0x0012)!.value));
      reply(code === null ? message(SUCCESS | type, txid, []) : message(ERROR | type, txid, code ? [errorCode(code)] : []));
    } else {
      reply(message(SUCCESS | type, txid, []));
    }
  });
  await new Promise<void>((ready) => server.bind(0, '127.0.0.1', ready));
  return server.address().port;
}

function secretFile(content: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'turn-probe-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'secret');
  writeFileSync(file, `${content}\n`);
  chmodSync(file, 0o600);
  return file;
}

function probe(port: number, env: Record<string, string>): Promise<{ status: number; out: string }> {
  return new Promise((done) => {
    execFile('python3', ['-I', 'deploy/iran-relay/turn_probe.py', '127.0.0.1', String(port), 'udp'], {
      env: { PATH: process.env.PATH, PEER_IP: LIVEKIT, PINGS: '1', ...env } as unknown as NodeJS.ProcessEnv,
    }, (error, stdout, stderr) => done({ status: error ? Number(error.code) : 0, out: stdout + stderr }));
  });
}

const onlyLiveKit = (code: number) => (ip: string) => (ip === LIVEKIT ? null : code);
const minted = (secret: string) => (username: string) => createHmac('sha1', secret).update(username).digest('base64');

describe('turn_probe.py', () => {
  it('passes a relay that only reaches LiveKit, with a credential minted from the shared secret', async () => {
    const port = await turnServer(minted('shared'), onlyLiveKit(403));
    const result = await probe(port, { TURN_SECRET_FILE: secretFile('shared') });
    expect(result.out).toContain('permission to 1.1.1.1 (must be refused): REFUSED 403');
    expect(result.status).toBe(0);
  });

  it("checks LiveKit's own TURN with a participant's credential, against every peer it is given", async () => {
    const port = await turnServer((username) => (username === 'participant' ? 'given' : 'other'), onlyLiveKit(0));
    const result = await probe(port, {
      TURN_USERNAME: 'participant', TURN_PASSWORD_FILE: secretFile('given'), DENIED_PEER: '1.1.1.1, 10.0.0.1',
    });
    expect(result.out).toContain('permission to 1.1.1.1 (must be refused): REFUSED');
    expect(result.out).toContain('permission to 10.0.0.1 (must be refused): REFUSED');
    expect(result.out).not.toContain('given');
    expect(result.status).toBe(0);
  });

  it('fails when one of those peers is accepted', async () => {
    const port = await turnServer(() => 'given', (ip) => (ip === '1.1.1.1' ? 403 : null));
    const result = await probe(port, {
      TURN_USERNAME: 'participant', TURN_PASSWORD_FILE: secretFile('given'), DENIED_PEER: '1.1.1.1,10.0.0.1',
    });
    expect(result.out).toContain('permission to 10.0.0.1 (must be refused): ACCEPTED');
    expect(result.status).toBe(1);
  });
});
