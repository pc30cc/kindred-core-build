/**
 * The media server of the calls' full-stack spec (e2e/callActionsFullStack.spec.ts),
 * on ports of its own on this machine:
 *
 *   · LIVEKIT_REAL=1: the LiveKit server production runs
 *     (docker-compose.livekit.yml, 1.8.4), from LIVEKIT_BIN. Its bytes are
 *     compared with the pinned ones before it is started. To get it: the archive
 *     livekit_1.8.4_linux_amd64.tar.gz of the release v1.8.4 of
 *     github.com/livekit/livekit (sha256 b660f4a7…4d2dae, in the release's own
 *     checksums.txt);
 *   · else: what answers "yes" to its API, so that a call can be asked for and
 *     stand in the line. No media passes, and nobody is ever in a room.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { networkInterfaces, tmpdir } from 'node:os';
import path from 'node:path';
import jwt from 'jsonwebtoken';

export const REAL_MEDIA = process.env.LIVEKIT_REAL === '1';
const BINARY_SHA256 = '6ebe68e3ec9ed5f1bd4d20b1e13b787296d74cc3b7f89e3eba7aa8d962e3bec3';

/** What Chromium needs to join it: a camera, a microphone and a screen of its own making, each still asked for as a page asks. */
export const MEDIA_ARGS = [
  '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream=display-media-type=browser', '--autoplay-policy=no-user-gesture-required',
  // The site is https and the media server is on this machine.
  '--disable-features=LocalNetworkAccessChecks',
];

export interface Seat { identity: string; sources: string[]; canPublish: string[] }

export class MediaServer {
  readonly key = 'e2e_key';
  readonly secret = 'e2e_secret_for_this_machine_only_0123456789';
  private child: ChildProcess | null = null;
  private stand: Server | null = null;
  private folder = '';
  log = '';

  /** `port`, `port + 1` and `port + 2`; its webhooks go to `api`. */
  constructor(readonly port: number, private readonly api: string) {}

  get http(): string { return `http://127.0.0.1:${this.port}`; }
  get ws(): string { return `ws://127.0.0.1:${this.port}`; }

  async start(): Promise<void> {
    if (!REAL_MEDIA) {
      this.stand = createServer((req, res) => {
        res.setHeader('content-type', 'application/json');
        req.resume().on('end', () => res.end(/ListRooms$/.test(req.url ?? '') ? '{"rooms":[]}' : /ListParticipants$/.test(req.url ?? '') ? '{"participants":[]}' : '{}'));
      });
      await new Promise<void>((ready) => { this.stand!.listen(this.port, '127.0.0.1', ready); });
      return;
    }
    const binary = process.env.LIVEKIT_BIN;
    if (!binary) throw new Error('LIVEKIT_REAL=1 needs LIVEKIT_BIN, the livekit-server 1.8.4 binary');
    const sum = createHash('sha256').update(readFileSync(binary)).digest('hex');
    if (sum !== BINARY_SHA256) throw new Error(`LIVEKIT_BIN is not livekit-server 1.8.4 (linux, amd64): sha256 ${sum}`);
    // The media goes over an address of this machine: a browser offers none on the loopback.
    const own = Object.values(networkInterfaces()).flat().find((one) => one && one.family === 'IPv4' && !one.internal);
    if (!own) throw new Error('this machine has no address for the media');
    this.folder = mkdtempSync(path.join(tmpdir(), 'livekit-e2e-'));
    const file = path.join(this.folder, 'livekit.json');
    // (YAML reads JSON.)
    writeFileSync(file, JSON.stringify({
      port: this.port, bind_addresses: ['127.0.0.1'],
      rtc: { tcp_port: this.port + 1, udp_port: this.port + 2, use_external_ip: false, node_ip: own.address },
      keys: { [this.key]: this.secret }, webhook: { api_key: this.key, urls: [`${this.api}/api/calls/livekit/webhook`] }, logging: { level: 'info' },
    }));
    this.child = spawn(binary, ['--config', file], { stdio: ['ignore', 'pipe', 'pipe'] });
    for (const out of [this.child.stdout, this.child.stderr]) out?.on('data', (d: Buffer) => { this.log += d.toString(); });
    for (let i = 0; ; i++) {
      if (await fetch(this.http).then((r) => r.ok, () => false)) return;
      if (i === 60 || this.child.exitCode !== null) throw new Error(`livekit-server did not start: ${this.log.slice(-1500)}`);
      await new Promise((r) => setTimeout(r, 250));
    }
  }

  /** Who is in the room, what they publish, and what they may: asked of the media server itself. */
  async seats(room: string): Promise<Seat[]> {
    const token = jwt.sign({ video: { roomAdmin: true, room } }, this.secret, { issuer: this.key, expiresIn: '1m' });
    const res = await fetch(`${this.http}/twirp/livekit.RoomService/ListParticipants`, {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ room }),
    });
    const body = await res.json() as { participants?: { identity: string; tracks?: { source?: string }[]; permission?: { can_publish_sources?: string[] } }[] };
    return (body.participants ?? []).map((p) => ({
      identity: p.identity, sources: (p.tracks ?? []).map((t) => t.source ?? 'UNKNOWN').sort(), canPublish: [...(p.permission?.can_publish_sources ?? [])].sort(),
    }));
  }

  async stop(): Promise<void> {
    this.stand?.close();
    if (this.child && this.child.exitCode === null) {
      this.child.kill('SIGTERM');
      await once(this.child, 'exit');
    }
    if (this.folder) rmSync(this.folder, { recursive: true, force: true });
  }
}
