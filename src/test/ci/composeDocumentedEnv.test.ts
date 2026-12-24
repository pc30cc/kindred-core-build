/**
 * What the self-host documents tell an operator to set reaches the container
 * that reads it. `--env-file` (and Coolify's variables of a compose resource)
 * only fill the `${...}` of the compose file: a variable its service does not
 * name stays outside the container, whatever the operator sets.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const compose = readFileSync('docker-compose.yml', 'utf8');
const guide = readFileSync('SELF_HOST_GUIDE.md', 'utf8');
const NAME = /`([A-Z][A-Z0-9]*_[A-Z0-9_]+)`/g;

/** One service of docker-compose.yml: every variable it passes on from outside, as name → value. */
function passedOn(service: string): Map<string, string> {
  const block = new RegExp(`\\n {2}${service}:\\n([\\s\\S]*?)(?=\\n {2}[a-z][a-z0-9-]*:\\n|\\nvolumes:\\n)`).exec(compose)?.[1] ?? '';
  return new Map([...block.matchAll(/^ {6}- ([A-Z0-9_]+)=(\$\{\1[}:].*)$/gm)].map((m) => [m[1], m[2]]));
}
const between = (from: string, to: string) => {
  const start = guide.indexOf(from);
  const end = guide.indexOf(to, start);
  expect([start, end], `${from} … ${to}`).not.toContain(-1);
  return guide.slice(start, end);
};
const namesIn = (text: string) => [...new Set([...text.matchAll(NAME)].map((m) => m[1]))];

describe('docker-compose.yml passes on what SELF_HOST_GUIDE.md documents', () => {
  it('the backend: every variable of the guide\'s table', () => {
    const table = between('## Server Environment Variables', '## Frontend Environment Variables');
    const named = table.split('\n').filter((l) => l.startsWith('| `')).flatMap((l) => namesIn(l.split('|')[1]));
    expect(named.length).toBeGreaterThan(15);
    expect(named.filter((name) => !passedOn('backend').has(name))).toEqual([]);
  });

  it('the backend: Search Console, Gmail and Yahoo', () => {
    const named = namesIn(between('#### Optional: SEO', '### Reverse Proxy (nginx example)'))
      .filter((name) => !name.startsWith('CHANNELS_')); // the worker's own
    expect(named).toEqual(expect.arrayContaining(['GOOGLE_GMAIL_OAUTH_REDIRECT_URI', 'GMAIL_PUBSUB_TOPIC', 'YAHOO_OAUTH_CLIENT_ID']));
    expect(named.filter((name) => !passedOn('backend').has(name))).toEqual([]);
  });

  it('the Channels Worker: what the guide sets there too', () => {
    const own = [...between('#### Optional: Gmail', '### Reverse Proxy (nginx example)')
      .matchAll(/On the \*\*Channels Worker\*\* service[\s\S]*?(?=\n\n)/g)].flatMap((m) => namesIn(m[0]));
    expect(own).toEqual(expect.arrayContaining(['GOOGLE_OAUTH_CLIENT_ID', 'YAHOO_OAUTH_REDIRECT_URI', 'CHANNELS_YAHOO_POLL_INTERVAL_MS']));
    expect([...own, 'CHANNELS_WORKER_HEARTBEAT'].filter((name) => !passedOn('channels-worker').has(name))).toEqual([]);
  });

  it('every variable of .env.docker.example', () => {
    const example = [...readFileSync('.env.docker.example', 'utf8').matchAll(/^(?:# )?([A-Z][A-Z0-9_]+)=/gm)].map((m) => m[1])
      .filter((name) => name !== 'POSTGRES_PASSWORD'); // docker-compose.postgres.yml's
    expect(example.filter((name) => !compose.includes(`\${${name}`))).toEqual([]);
  });

  it('the widget\'s files of a split deployment (DEPLOYMENT.md)', () => {
    expect([...passedOn('backend').keys()]).toEqual(expect.arrayContaining(['WIDGET_ASSET_BASE_URL', 'WIDGET_MANIFEST_URL']));
  });

  it('the invitations worker reads the mail provider the Super Admin saved', () => {
    // Its secrets are encrypted under the master key, and the mail's links and logo use the panel's address.
    expect([...passedOn('invitations-worker').keys()]).toEqual(expect.arrayContaining(['PLUGIN_SECRETS_MASTER_KEY', 'APP_BASE_URL']));
  });
});

describe('docker-compose.livekit.yml', () => {
  it('passes on every LIVEKIT_* its startup script reads', () => {
    const livekit = readFileSync('docker-compose.livekit.yml', 'utf8');
    const read = new Set([...livekit.matchAll(/\$\$\{(LIVEKIT_[A-Z0-9_]+)/g)].map((m) => m[1]));
    const given = new Set([...livekit.matchAll(/^ {6}(LIVEKIT_[A-Z0-9_]+): \$\{\1[}:]/gm)].map((m) => m[1]));
    expect(read.size).toBeGreaterThan(20);
    expect([...read].filter((name) => !given.has(name))).toEqual([]);
  });
});
